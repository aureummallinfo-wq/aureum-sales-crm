# Aureum CRM PostgreSQL architecture

> This legacy filename is retained for existing links. The production source of truth is the VPS PostgreSQL database. Neon is permitted only for isolated preview or development environments and must never use production credentials.

## Source of truth

The production schema lives under the `crm` PostgreSQL schema on the VPS. New records use UUID primary keys and retain the old application IDs in `legacy_id` columns during the API migration. The original `public.aureum_crm_state` table is retained as a recovery and compatibility snapshot; it is not the target architecture. Only compatibility-handled requests queue idempotent reconciliation; relationally handled requests remain authoritative in the normalized VPS PostgreSQL database and do not write back to the snapshot.

The VPS application uses `DATABASE_URL`; the guarded migration runner uses `DATABASE_URL_UNPOOLED` when configured, otherwise the approved direct PostgreSQL connection. Production must set `AUREUM_DATABASE_DRIVER=postgres`.

## Migration commands

```powershell
node scripts/apply-schema-migrations.js --status
node scripts/apply-schema-migrations.js --apply
node scripts/apply-schema-migrations.js --require-current
```

Production migrations must run only through `scripts/deploy-vps-release.sh` and `scripts/apply-schema-migrations.js` after a verified backup. Never run `pnpm db:migrate`, `npm run db:migrate`, or `scripts/migrate-database.js` against production; those commands are limited to isolated disposable development databases. Use an isolated PostgreSQL staging database with production-like schema and sanitized data before production.

## Relationships

- `crm.workspaces` owns teams, users, CRM records, notifications, webhooks, automation events, and outbox events.
- `crm.users` belong to teams and own/assign CRM records.
- `crm.leads` can convert to exactly one `crm.customers` row through the unique `customers.lead_id` relationship.
- Leads use status/source lookup tables and the `lead_tag_assignments` many-to-many table.
- Customers and leads have separate notes, activity, and history tables.
- Follow-ups belong to a lead, a customer, or both and have status history.
- Chat messages use an XOR check so each message belongs to exactly one channel, group, or direct conversation.
- Webhook events use `(connection_id, idempotency_key)` uniqueness to prevent duplicate imports.
- Business events are published through `crm.outbox_events`; n8n is a consumer, not the system of record.

## Retention and automation

`crm.data_retention_policies`, `crm.scheduled_jobs`, and `crm.job_runs` provide the control plane for cleanup and scheduled workers. Complex automation remains in the Node service or n8n; PostgreSQL triggers only maintain `updated_at` and structural consistency.

## Current migration status

The legacy compatibility snapshot has been imported. Authentication, leads, customers, follow-ups, notifications, chat, users/agents, search, dashboards, reports, settings, webhook management, and public webhook ingestion use `backend/db/neon-repository.js` through the relational API adapter. The module name is historical; production selects the PostgreSQL driver and connects to the VPS database. The normalized `crm` schema is the authoritative read/write path for those modules; the legacy JSON snapshot remains only as a compatibility/recovery layer for older endpoints and local fixtures. Relationally handled requests do not write back to the snapshot, preventing the legacy layer from becoming a second source of truth.

The outbox worker is available at `pnpm run outbox:process`, and lead/customer/follow-up/chat mutations enqueue events. It will not deliver externally until `N8N_WEBHOOK_URL` and `N8N_WEBHOOK_SECRET` are configured. Email delivery, attachment/object storage, and provider-specific delivery still require their own production configuration and QA. Use `docs/production/DEPLOYMENT-RUNBOOK.md` and `docs/qa/CRM_PRODUCTION_GOAL_0_AUDIT_2026-12-11.md` for the current release path and verified production baseline.

Do not call a release production-ready until every route reads and writes the `crm` schema, the guarded migration ledger is current, backup/restore is verified, and parity/transaction plus production smoke tests pass.
