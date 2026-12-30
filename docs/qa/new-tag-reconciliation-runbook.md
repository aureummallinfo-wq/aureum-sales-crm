# NEW tag — historical reconciliation and release gates

## Why this repair is needed

The former lead list filtered `metadata.tags` for the manually selectable New label but calculated its New Leads card from the lifecycle status. A lead with an old New tag could therefore be listed alongside Contacted, Not Interested, Qualified, or No Response despite having recorded work. The two totals had different meanings. The legacy Active label was also treated as New. Reassignment's first-action date is assignment-specific, not the lead's lifetime history.

New must be a server-derived indication of a genuinely untouched, eligible lead, independent of acquisition method (Meta, Lead Bank, Manual/CRM, or other inbound). Existing genuine sales notes, contact history and saved tasks qualify as prior work even when unsuccessful, from a prior owner, or attached to the linked customer/reminder. A created lead, ordinary edit, assignment, status tag, duplicate submission, or synthetic next reminder does not prove contact/work; terminal records are not New. A failed save must not affect New. The new projection uses the same predicate in the registry rows, filters and counts. Stored New/Active labels are no longer authoritative and must not be reintroduced by manual selection or stale requests.

## Goal 1 — verify application release without a database mutation

- Release only a tested read-time canonical projection and write-path guarding. Check All Leads, My Leads, Clients and Follow-up task-saving visibility by role. Test successful and unsuccessful calls, meetings/messages, genuine legacy notes, synthetic schedule-only activity, duplicate imports, prior-owner/reassigned leads, terminal records, zero-page counts and lead-specific history (never generalize across unrelated opportunities that share a phone/contact).
- No tag cleanup should run automatically on startup, read, deploy or import. Data source, assigned owner/team, notes, tasks, task history, status history, reminders, evidence and notifications remain intact. Current lifecycle/status corrections require separate review; do not infer missing tasks by rewriting status history.

## Goal 2 — production candidate audit (separate authorization)

The supplied `scripts/new-tag-reconcile.js` is **read-only only**. It uses the application's `sqlLeadIsNew('l','ls.name')` predicate and runs under `REPEATABLE READ READ ONLY`, always rolling back. It reports aggregate counts: projected New, raw old New/Active labels, stale labels on non-New leads, stored New statuses that do not qualify, eligible leads missing the old tag, customer label removals and old relational tag assignments. A private review plan includes the exact old tag arrays/strings, candidate replacements and current lead/customer IDs plus a SHA-256 candidate digest. No names, phone numbers, messages, tokens or descriptions are printed. The candidate file includes internal identifiers and original tag values; restrict it to authorized staff. Do not commit or upload it.

On the explicitly approved server/clone and a protected POSIX directory with a valid Super Admin session for the precise workspace, set the authorized `DATABASE_URL_UNPOOLED` (or `DATABASE_URL`) securely in the environment. Supply the session token through stdin without echoing or logging it. Example arguments, not executable production authorization:

```sh
# WORKSPACE_UUID and PRIVATE_PLAN must point to a verified workspace and a new private file.
node scripts/new-tag-reconcile.js --preview "$WORKSPACE_UUID" "$PRIVATE_PLAN"
```

There is no apply option. Review aggregate counts against an independent database snapshot, confirm the exact plan digest and check an authorized UI sample: one never-worked lead of each source, one false New, one historical note, one unsuccessful call, one status-only/administrative record, one reassignment, and one terminal lead. Review status contradictions rather than assuming every stored non-New status or every tag is contact evidence. A new qualifying task or changed raw tags invalidates the reviewed candidate digest. The plan is not a full backup.

## Goal 3 — optional physical cleanup (not executed or automatically enabled)

After the user approves the exact candidate digest and a separate maintenance window, take and verify a restorable PostgreSQL backup (include schema, tables and migration ledger), rehearse restore to an isolated database, pause every CRM/import/webhook/background writer, validate workspace identity and role authorization. An independently reviewed repair script/SQL must:

1. Begin `SERIALIZABLE`, set a bounded lock/statement timeout, and lock `crm.leads`, `crm.customers`, `crm.lead_tags`, `crm.lead_tag_assignments` and all canonical work-evidence tables (`crm.lead_activities`, `crm.customer_activities`, `crm.lead_notes`, `crm.customer_notes`, `crm.follow_ups`, `crm.follow_up_activities`, `crm.tasks`, `crm.lead_statuses`) before recomputing the candidate snapshot. Abort on any digest drift rather than silently expanding the plan. Re-check the Super Admin session/workspace under the maintenance gate.
2. Update **only** the `metadata.tags` key on live workspace leads/customers that have actual raw New/Active labels. Preserve ordering, duplicates, custom/unrelated labels and all other metadata. The preview leaves malformed unsupported values unchanged for manual review. String-delimited tags normalize to an array *only when* a matching old label is removed. Use parameterized, compare-and-set updates (the listed values are placeholders, not live identifiers):

```sql
UPDATE crm.leads
SET metadata = jsonb_set(metadata, '{tags}', $3::jsonb, true)
WHERE workspace_id = $1 AND id = $2 AND deleted_at IS NULL
  AND metadata->'tags' IS NOT DISTINCT FROM $4::jsonb
RETURNING id;
-- Same shape for crm.customers with its approved plan rows.
```

3. Remove old active `crm.lead_tag_assignments` rows for only the reviewed New/Active `tag_id` and `lead_id` pairs, joined against a live lead and tag in the same workspace. Keep the New vocabulary/configuration row for read-only filter display; do not delete the lead record, lead/tag history or other labels. Audit every removed assignment, recording its original `assigned_at` and `assigned_by`. Never touch archived/deleted leads or other workspaces.
4. Append a maintenance audit event in the same transaction with before/after tags or removed assignment, authorized actor, workspace, approved digest and verified backup reference. On audit failure, unexpected affected-row count, conflict or lock timeout, roll back the entire transaction. Do NOT insert fabricated sales activity or alter first-response/contact timestamps, schedule dates, status history, sales notes, or lead ownership. Physical metadata changes may advance database `updated_at` through normal triggers; do not treat that as customer contact.
5. Recompute the canonical New set and compare exact IDs (not just totals) against the approved plan. Verify all non-tag data, live lead and customer counts, and the current status values remain unchanged. Confirm no old stored labels or reviewed old assignments remain; confirm eligible untouched leads still have projected New without a manually stored label. Commit only after all invariants and audit checks pass. Otherwise roll back. Resume writers after read-only post-commit QA; recovery requires the verified backup or a separately audited restoration of the exact approved pre-images before accepting further writes.

## KPI and accountability parity

A saved genuine sales note/task removes New, but that is **not** proof of an answered call or successful contact. The Working/Activity/KPI metrics and ART must continue using explicit performed activities, recorded outcomes and receipt time. `backend/kpi-report-domain.js::classifyPerformed` excludes administrative, scheduling, plain notes and terminal disposition rows; `backend/db/kpi-report-repository.js` fetches lead-owned events and uses command receipt identity to deduplicate. Keep that report contract intact. Do not inflate KPI Work/ART by substituting New/not-New, arbitrary status tags, assignment acknowledgement, metadata cleanup, or changed `updated_at`; instead document the difference between an untouched queue and performed-sales metrics, and review legacy reported notes separately if measurement policy changes. Persist note/task save evidence per lead/opportunity; future multi-lead client changes must not use one client's unrelated opportunity to mark another as worked. Dashboard, registry and future alerting should use the same canonical lifetime New calculation; reassignment/needs-action remains a separate current-owner acknowledgement/work signal.

## Status

This is a review-only tool and a runbook. Neither production reconciliation nor a production backup/restore rehearsal has been performed by this change. Live counts are unknown until an authorized database preview is run. The normal application release need not wait for physically removing old raw labels because those labels are ignored by the canonical projection.
