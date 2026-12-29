# Aureum CRM deployment runbook

## Required runtime configuration

Set these variables in the VPS container environment and in the production worker environment. Do not commit their values.

```text
DATABASE_URL                 # Direct PostgreSQL connection used by the VPS API
DATABASE_URL_UNPOOLED        # Optional direct connection used by migrations
AUREUM_DATABASE_DRIVER=postgres
AUREUM_WORKSPACE_ID          # workspace_default in the current production database
AUREUM_SESSION_SECRET
N8N_WEBHOOK_URL              # n8n outbox consumer endpoint
N8N_WEBHOOK_SECRET           # shared outbox request secret
```

Preview deployments may set `AUREUM_DATABASE_DRIVER=neon` only when they use a separate development database. Never point a preview or development deployment at the production VPS database.

The following integrations are optional for the CRM API but required for their full production features:

```text
RESEND_API_KEY               # access and password-reset email delivery
BLOB_READ_WRITE_TOKEN        # object storage for standalone chat uploads
```

## Local verification

```powershell
pnpm install
pnpm check
pnpm test
pnpm qa
pnpm start
```

`pnpm db:migrate:dry` and `pnpm db:migrate` may be used only against an isolated disposable local database. Verify that `DATABASE_URL` does not reference the VPS before running them. Staging and production must use the guarded schema ledger through `scripts/deploy-vps-release.sh` and `scripts/apply-schema-migrations.js`.

The first API request initializes the database and must report `Aureum CRM connected to VPS PostgreSQL`. An unauthenticated `GET /api/auth/me` returns 401 when initialization succeeds; a 200 response from a page such as `/follow-ups` only confirms that the app shell can load. Do not include `pnpm outbox:process` in normal release verification: it may deliver queued events when webhook settings are present. Run it only with an explicitly isolated test database and a non-production test endpoint.

## Database startup failures

Pages and static assets remain available during a database initialization failure. API requests return HTTP 503 with `code: DATABASE_UNAVAILABLE` and `Retry-After: 5`. Concurrent requests share one initialization attempt; after a failed attempt, a later API request can retry after the five-second cooldown. Production never falls back to local demo records, and rejected writes do not queue a legacy snapshot sync.

If this occurs in production, inspect the CRM container logs for `CRM database initialization failed` and its exception. Check PostgreSQL connectivity, required migrations and the container's `DATABASE_URL`, `AUREUM_DATABASE_DRIVER`, and `AUREUM_WORKSPACE_ID`. The generic JSON error alone does not identify which of these failed. A missing workspace continues to block API access until its configuration or database record is corrected.

## Request protection and screen recovery

Apply `db/migrations/010_request_rate_limits.sql` through the release migration process **before deploying** this runtime. The standard migration script includes it. Production request budgets use atomic PostgreSQL counters shared across instances. A missing counter table blocks API work with `REQUEST_PROTECTION_UNAVAILABLE`; pages and liveness continue to load. Local mode uses bounded in-memory counters.

| Request category | Default per minute | Identity |
|---|---:|---|
| Login | 30 | Client IP |
| Ordinary reads | 300 | Authenticated user and workspace |
| Ordinary writes | 60 | Authenticated user and workspace |
| Imports, previews, exports | 10 | Authenticated user and workspace |
| Public webhook ingestion | 120 | Connection and client IP |
| Unauthenticated API traffic | 120 | Client IP |

Overrides are documented in `.env.example`. These defaults are initial safeguards, not measured capacity guarantees; tune them using real traffic, including polling and multiple tabs. Limit responses use HTTP 429 with `Retry-After`. Forwarded IP headers are trusted only when the runtime is explicitly configured behind a trusted proxy. A bounded per-instance ingress budget (3,000/IP/minute) runs before database work, and the API admits at most 40 active requests per instance. These local guards supplement the shared counters; the VPS firewall can reject abuse before the application.

PostgreSQL connections use a 10-second connection timeout and share an 18-second API request deadline. A timeout does not prove that a database write was cancelled: writes are never automatically replayed, and an uncertain save prompts the user to refresh the record before trying again. Identical simultaneous client saves share one in-flight request; this does not provide durable idempotency across refreshes or different clients.

Each screen renders inside an error boundary; inactive screens are not evaluated. A failed screen keeps the sidebar and a Retry action. Drawers can be closed after render errors. A transient startup session-check error displays a recovery screen; a confirmed HTTP 401 still requires sign-in. Recovery rechecks the existing cookie and restores the requested route.

Use `GET /api/health/live` for process liveness (no database dependency) and `GET /api/health/ready` for initialization plus a fresh database query. Readiness returns only service status, not account data. `X-Request-Id` identifies failed API requests in sanitized runtime logs. External monitoring, alert destinations, firewall settings, backups and restore drills still require deployment/account configuration.

## Backup creation safeguards

`scripts/backup-vps-postgres.sh` writes only inside `AUREUM_DB_BACKUP_APPROVED_ROOT` (default `/opt/aureum-sales-crm/backups`). `AUREUM_DB_BACKUP_DIR` may select that directory or one of its descendants. The script rejects broad roots after normalization, path traversal, symlink components or outputs, mount-delimiter/control characters, and existing output names. It never deletes older backups; retention and off-host replication remain separate, explicitly approved operations.

Before dumping, the script queries `pg_database_size`, then requires free space equal to the database size multiplied by `AUREUM_DB_BACKUP_SAFETY_PERCENT` (default 150%) plus `AUREUM_DB_BACKUP_RESERVE_BYTES` (default 536870912, or 512 MiB). The live connection string is passed through a mode-0600 temporary environment file that is removed by an exit trap, rather than placed in Docker's command-line arguments.

The dump is written as a same-directory `.partial` file, checked with `pg_restore --list`, synced, and atomically renamed without overwriting an existing file. Its mode is 0600. A matching `.sha256` manifest is also written, synced, and atomically renamed; a failed run removes only files created for that exact attempt. For guarded deployment, the caller may create an empty, caller-owned mode-0600 file and pass its absolute path in `AUREUM_DB_BACKUP_RESULT_FILE`. The backup script then publishes only `dump_path` and `manifest_path` into that file, allowing the deployer to verify the exact artifacts without parsing console output.

The default client image is `postgres:16-alpine`, matching the production PostgreSQL major version. For production, set `AUREUM_PGDUMP_IMAGE` to a reviewed PostgreSQL 16 image pinned by immutable digest, for example `registry.example/postgres:16-alpine@sha256:<reviewed-digest>`, and pre-pull that exact image before the maintenance window. The script refuses an unpinned `latest` tag.

## Backup restore drill

After `scripts/backup-vps-postgres.sh` creates a custom-format dump, verify the dump and its adjacent SHA-256 manifest before approving migrations:

```bash
bash scripts/verify-vps-postgres-restore.sh \
  /opt/aureum-sales-crm/backups/aureum-crm-YYYYMMDDTHHMMSSZ.dump \
  /opt/aureum-sales-crm/backups/aureum-crm-YYYYMMDDTHHMMSSZ.dump.sha256
```

The manifest argument is optional only when the adjacent `<dump>.sha256` filename is used. The command first requires one entry containing the freshly computed SHA-256 and exact supplied dump filename; alternate, absolute, or traversal targets fail closed. It does not read `DATABASE_URL` or inspect the live CRM/PostgreSQL containers. It validates the archive without network access, creates a uniquely named internal Docker network and disposable PostgreSQL 16 container with no published ports, restores with `--no-owner --no-acl`, verifies the migration ledger and core CRM tables, and prints aggregate counts only. On exit it removes only its exact label-verified resources and deletes the disposable container's anonymous PostgreSQL data volume so restored CRM data is not retained. Keep the verified dump and checksum outside the release directory according to the backup-retention policy.

## VPS deployment sequence

CI transfers a read-only release tree with a full-SHA marker and a canonical SHA-256 manifest. The manifest checksum travels separately to `scripts/deploy-vps-release.sh`; changed, missing, extra, writable, symlinked, or otherwise unverified release paths fail before the image build. The deployer also requires at least `AUREUM_MIN_FREE_KB` on Docker's root filesystem before and after the build and verifies the built image revision label.

For a release marked `[migrate-vps]`, set the protected production environment variable `AUREUM_MAINTENANCE_ACKNOWLEDGEMENT` to `writes-paused:<full-release-sha>`. This acknowledgement is independent of the commit marker. When migrations are pending, the deployer first backs up the running database and rehearses the exact candidate migrations against an isolated restore. A failed rehearsal leaves production running. It then stops the CRM container, takes and verifies a second current backup, and applies migrations while application writes are paused. Pause other direct database writers before cutover. Remove or rotate the acknowledgement after the release.

The candidate receives runtime settings through a temporary mode-0600 env file; the migration gate receives only `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, and optional `AUREUM_SCHEMA_LOCK_TIMEOUT_MS`. Before stopping the live container, deployment requires exact current/candidate `HostConfig` parity and rejects runtime overrides of image-owned entrypoint, command, healthcheck, labels, stop signal, user, working directory, ports, volumes, or shell. The only supported bind mounts are the existing `/opt/aureum-sales-crm/android-releases` to `/var/lib/aureum/releases/android` and `/opt/aureum-sales-crm/data` to `/data`; other mount configurations fail closed. Security options, resource limits, logging, restart, port, device, DNS, or related settings must also match rather than being silently dropped. An inactive `aureum-sales-crm.previous` from an older release must be inspected and preserved under a unique name before a new deployment uses the rollback name. Rollback protection is armed immediately before the first stop and remains armed until readiness succeeds.

The only automatic exception to the occupied rollback-slot refusal is the first migration-free ordinary release from the completed source-tag final container. The initial check is read-only. After candidate parity and both read-only schema gates pass, and under the deployment lock, the archiver rechecks the protected completed journal and source coordinator's exact old app ID/image/revision, the active app and database IDs, stopped predecessor and source-private state, expected mounts, and live readiness. It records durable private intent and renames that exact stopped predecessor by its full ID to a unique `.previous.archive-<id-prefix>` name without deleting or starting it, then verifies identity/state and records private evidence. A changed identity, occupied archive, incomplete journal, or any failed check stops the release before live cutover. No database migration or source backfill runs on this path. All other occupied rollback slots still require operator review; never remove or start an archived pre-source predecessor as a workaround.

`AUREUM_PREFLIGHT_ONLY=1` builds the candidate and checks its runtime parity without stopping the live CRM, archiving a predecessor, taking a backup, or applying migrations. It cleans up its candidate on exit. Use it with the same immutable release archive and manifest before requesting a write-freeze window.

1. Build a Docker image from the reviewed Git commit and tag it with that commit SHA.
2. Take a PostgreSQL backup while the current service is running and pass it through `scripts/verify-vps-postgres-restore.sh` with the exact candidate image as its third argument. The isolated restore applies pending migrations, requires the resulting schema to be current, and verifies business row counts. Then pause writes, stop the current CRM, and take another verified backup before changing the production database.
3. Apply migrations with `scripts/apply-schema-migrations.js` using the direct PostgreSQL connection; do not run schema changes from a request handler. `scripts/deploy-vps-release.sh` does this automatically in the new image before switching containers. By default, it uses `scripts/backup-vps-postgres.sh`, receives the exact dump/manifest paths through a private result file, and runs `scripts/verify-vps-postgres-restore.sh` against those exact artifacts before any baseline or migration is recorded. A custom `AUREUM_DB_BACKUP_COMMAND` cannot bypass the isolated candidate rehearsal when migrations are pending. For migration-free releases it must publish the same two result keys and be paired with `AUREUM_DB_RESTORE_VERIFY_COMMAND`; that verifier receives `AUREUM_VERIFIED_BACKUP_PATH` and `AUREUM_VERIFIED_BACKUP_MANIFEST_PATH` and must succeed before migration can continue.
   Never run `pnpm db:migrate` against production: it re-runs every migration, including files that rewrite records, and upserts the legacy `aureum_crm_state` snapshot over live data. It is disabled when `NODE_ENV=production`.
4. Recreate the CRM container with the explicit production environment, including `AUREUM_DATABASE_DRIVER=postgres` and `DATABASE_URL`.
5. Verify `/api/health/ready`, login, role boundaries, `/api/reports`, `/api/settings/webhooks`, and a signed public webhook request against the production URL.
6. Run the outbox worker on a scheduler or n8n polling/trigger workflow. Treat `crm.outbox_events` as the durable source and use `idempotency_key` for retries. Failed deliveries back off exponentially (1 minute doubling to 6 hours); after `OUTBOX_MAX_ATTEMPTS` (default 10) an event is parked with status `dead` and needs review. Lead events carry a `lead` block (`externalLeadId`, `externalSource`, `formId`, `pageId`, `currentStatus`) and `occurredAt` for the Meta CRM feedback workflow; free-text fields such as closure reasons are never sent.

### Schema migration gate

`crm.schema_migrations` records which files have run. An existing database needs a one-time baseline naming the last migration it already has, for example after confirming 013 is present: `node scripts/apply-schema-migrations.js --baseline-through=013`. The command refuses to record the baseline when a required object from that range is missing. Automated VPS deployment performs the same guarded baseline only when `AUREUM_SCHEMA_BASELINE_THROUGH` is explicitly set. Then:

- `--status` is read-only, including when the ledger does not exist. It lists applied and pending files, checksum/unknown-file drift, required objects and invariants that are missing, and aggregate row counts (no record contents). Exit code 3 means files are pending, 4 means no baseline, and 5 means ledger drift.
- `--apply` refuses checksum drift or ledger entries whose local migration file is missing, then applies pending files in order, each in its own transaction, and prints row counts before and after. `--through=014` stops after that file; the value must be exactly three digits.
- `--baseline-through=NNN` and `--apply` use a bounded advisory-lock wait (10 seconds by default, configurable from 1–60000 ms with `AUREUM_SCHEMA_LOCK_TIMEOUT_MS`) and fail without changing the ledger if the lock cannot be acquired.
- `--require-current` is read-only and exits non-zero unless the baseline exists, ledger names and checksums match local files, nothing is pending, and every required object/invariant exists.

Production recorded the original hash of migration 002 before later commits added columns to that source file. Migrations 023, 035, 036, and 037 own those later columns. The gate accepts only the exact recorded 002 hash paired with the exact reviewed current file hash and verifies the later columns; any other 002 content or ledger hash still fails. Migrations 027 and 028 retain their original trailing blank lines so their recorded hashes match without an exception. Do not rewrite applied ledger rows.

`014_edit_saved_notes.sql` also adds `note_id` to the metadata of historical activities that match exactly one note. `015_meta_crm_feedback.sql` copies Meta lead IDs from lead metadata into `external_lead_id` without changing `updated_at`.

For databases already migrated through `012_opportunity_closure.sql`, apply
the pending reconciliation migrations in order. Migration
`013_reconcile_legacy_not_interested.sql` documents the older legacy
reconciliation; `040_merge_closed_lost_into_not_interested.sql` is the current
Page 1 cutover. It is transactional and idempotent at the release gate: live
Closed Lost statuses and tags are canonicalized to Not Interested, terminal
reminders are cancelled without deletion, and customers, completed history,
notes, activities, and audit records remain searchable. The legacy Closed Lost
status row remains inactive for historical foreign-key references.

Page 2 is `041_canonical_not_interested_notifications.sql`. Apply it only after
Page 1. It activates the canonical `opportunity_not_interested` notification,
deactivates legacy Closed Lost notification definitions without deleting their
history, and seeds the new preference for existing users. The migration itself
creates no notification rows and sends no browser/mobile rings. New lead intake
now sends the existing `new_lead_received` event to the in-app feed plus the
configured browser/mobile push channels, while Follow-up reminders retain their
existing dedupe keys and push delivery. A live Not Interested transition sends
one canonical outcome notification per permitted recipient; repeated saves are
idempotent and old notification history is rendered as Not Interested.

After deployment, verify these release checks:

```sql
SELECT event_key, is_active
FROM crm.notification_definitions
WHERE event_key IN ('opportunity_not_interested', 'deal_closed_lost', 'opportunity_closed_lost');

SELECT count(*) AS legacy_live_notifications
FROM crm.notifications
WHERE event_key IN ('deal_closed_lost', 'opportunity_closed_lost');
```

The second query is a history count, not a deletion target. Verify the CRM
bell feed shows those records as Not Interested, then test one Meta intake lead,
one All Leads/browser subscription, and one Follow-up reminder with a registered
mobile token. Confirm one in-app row and one push delivery per event, then retry
the same intake or refresh the same screen and confirm no duplicate ring.

Vercel may continue to create previews for feature branches. Preview deployments must use an isolated database and must never share the production VPS credentials.

## Current known blockers

- No n8n URL/secret is configured in the local environment, so no external outbox delivery has been attempted.
- No email provider key is configured; access/reset actions persist onboarding state but return a draft delivery status.
- No object-storage token is configured; chat messages can persist attachment metadata/content, while the standalone upload endpoint returns a storage-required response.
- The exact repeatable container recreation command or Compose file should be stored with the deployment configuration so a restart cannot lose the database environment.
