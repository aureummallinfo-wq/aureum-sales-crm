# CRM Cross-Screen Release Gate — 11 December 2026

## Executive decision

**Code candidate: GO. Production deployment: CONDITIONAL GO. Goal 0 architecture audit: PASS.**

The Lead → Customer/Follow-up → Recent Task → Next Pending Task → History → Reports/Activity path is coherent in the local memory workflow, the PostgreSQL-compatible relational test workflow, and a real headless Chrome session.

The live architecture is now confirmed as VPS PostgreSQL with a running CRM container, one active resolved workspace, healthy liveness/readiness endpoints, and a valid migration ledger. Production must still not be promoted until the VPS PostgreSQL database has a verified backup and restore drill, migrations 040 through 042 pass staging rehearsal, the release candidate is frozen, and the same smoke checks pass against the exact production-like candidate.

## Goal 0 production audit evidence

| Check | Result |
| --- | --- |
| Public liveness | Pass - status `ok` |
| Database readiness | Pass - status `ready`, database connected |
| Runtime | Pass - Hostinger VPS and `aureum-sales-crm` container running |
| Database architecture | Pass - `postgres` driver on a non-Neon PostgreSQL host |
| Workspace | Pass - configured key resolves to one active workspace |
| Migration ledger | Pass - 40 applied entries; latest is `039_hourly_agent_activity_report.sql` |
| Pending against candidate | `040_merge_closed_lost_into_not_interested.sql`, `041_canonical_not_interested_notifications.sql`, `042_manager_coaching_actions.sql` |

No live write, migration, restart, configuration change, or deployment was performed. Full summary: `docs/qa/CRM_PRODUCTION_GOAL_0_AUDIT_2026-12-11.md`.

## Scope verified

| Area | Release result | Evidence |
| --- | --- | --- |
| Lead/customer ownership | Pass | Lead, customer, agent, and team relationship is retained through the Follow-up API. Cross-agent and cross-team access is denied. |
| Recent and next task | Pass | Recent Task renders above Next Pending Task. Next date and time are required. |
| History | Pass | Complete customer history, notes and remarks, follow-up activity, reschedule history, and Add note are separated under History. |
| Follow-up table | Pass | Final nine columns, masked/copyable number, sticky header, sorting, and Add New Task are present. |
| Follow-up filters | Pass | Today, Yesterday, Tomorrow, custom range, canonical task types, and separate overdue categories work. |
| Task taxonomy | Pass | Call, Message, Arrange meeting, Meet client, and Follow-ups are canonical. Legacy labels are accepted only for compatibility. |
| Not Interested | Pass | Terminal outcome closes the opportunity atomically, cancels the active reminder, keeps history, and does not expose Closed Lost in the live UI. |
| Manager remarks | Pass | Super Admin, Sales Manager, and team-scoped Project Manager can write them; Sales Agent is denied. Remarks remain visible in task/history/report data. |
| Message templates | Pass | WhatsApp, SMS, Email, and Catalogue each insert a distinct format ending with `Sale Remarks:`. Channel and legacy compatibility values persist. |
| Reports | Pass | Filters, KPIs, ART%, agent table, CSV, agent drill-down, manager coaching, and activity sections render from the same scoped dataset. |
| Hourly activity | Pass | Working-hours matrix, totals, sticky row/column behavior, and empty state render correctly. |
| Sidebar | Pass | Active route, role-aware badges, collapse behavior, mobile focus handoff, Escape close, and background scroll lock work. |
| Responsive layout | Pass | Reports and Follow-ups contain horizontal tables inside their own scroll areas without document-level horizontal overflow at 390×844. |
| Theme | Pass | CRM uses the same dark navy, cream, and gold family as the supplied HTML reference. Shared CRM variables control light/dark surfaces. |

## Real browser evidence

Command:

```powershell
node scripts/qa/browser-ui-check.js
```

Latest result:

- Browser checks: **30 passed / 0 failed**
- CRM runtime/console errors: **0**
- Desktop view: Reports, report agent drawer, Follow-ups, Follow-up History drawer
- Mobile view: Reports and Follow-ups at 390×844
- Reference: supplied `sales_activity_report.html`

Evidence folder:

`output/browser-qa/2026-12-11T17-21-20-782Z/`

Theme comparison:

| Token | CRM | Reference HTML |
| --- | --- | --- |
| Sidebar | `rgb(13, 23, 33)` | `rgb(13, 24, 35)` |
| Gold | `#c6a15b` | `#caa653` |
| Page | `rgb(247, 241, 231)` | `rgb(245, 241, 232)` |

The values are intentionally aligned to the shared CRM theme rather than copying isolated reference colors into one page.

## Automated regression evidence

- `npm run check`: passed
- `npm test`: **395 total, 392 passed, 0 failed, 3 skipped**
- Goal-based cross-screen E2E: passed
- Mobile sidebar targeted regression: **4 passed / 0 failed**
- `git diff --check`: passed

The three skipped checks require optional/live environment conditions; they are not failures. PostgreSQL-compatible relational fixtures and the local browser workflow both ran successfully.

## Defects found and resolved during this gate

1. Canonical task type/channel/outcome metadata was not consistently persisted in every relational create/update path.
2. Activity history did not always return saved task metadata.
3. Reused reminder rows could keep an older task type.
4. Terminal Not Interested could partially update memory state and then return an error.
5. Invalid next-task/channel/outcome combinations could fall back silently.
6. Project Manager report/coaching scope was inconsistent across layers.
7. Report URL filters and the active manager-coaching event binder required consolidation.
8. Restricted sidebar badge endpoints could be polled unnecessarily.
9. The final Module 9 render wrapper bypassed mobile background-scroll locking.
10. Terminal Not Interested could change lifecycle state before protected manager remarks were rejected.
11. Manager-coaching action, history, and notification writes were not transactionally atomic.
12. Date-scoped report activity could omit work performed on leads received before the selected range.
13. Follow-up sorting was page-local instead of globally ordered before pagination.
14. A selected Message template could disagree with the saved channel metadata.
15. Agent role/team metadata needed escaping before report HTML insertion.
16. CSV opened inside an agent drawer could export all agents instead of the selected agent.
17. Manager-coaching UI state could disappear after an unrelated rerender.
18. International phone masking could display an incorrect calling code.
19. Follow-up date options and Recent Task metadata still contained retired UI choices.
20. The browser harness could inherit production environment variables.
21. One E2E path used a standalone literal fixture credential instead of the shared generator.
22. Project Manager manager-remarks visibility did not use the normalized team-manager role contract.

All 22 items are covered by regression tests or the browser harness.

## Important functional boundary

The predefined WhatsApp, SMS, Email, and Catalogue controls are **CRM activity/note templates**. They record the selected channel, note, outcome, tag, and next task. They do not send a real message through WhatsApp, an SMS provider, or an email provider. Provider delivery and read receipts require a separate messaging integration.

## Production prerequisites

1. **Completed 11 December 2026:** the running production container uses `AUREUM_DATABASE_DRIVER=postgres`, a non-Neon VPS PostgreSQL host, one active resolved workspace, and a known `crm.schema_migrations` ledger ending at migration 039. Revalidate immediately before deployment.
2. Restore the production secret configuration outside Git; never print or commit secret values.
3. Create and verify a custom-format VPS PostgreSQL backup, checksum, and restore procedure.
4. Run `node scripts/apply-schema-migrations.js --status` and review the exact ledger-pending files and aggregate counts.
5. Apply only approved pending migrations through `scripts/deploy-vps-release.sh` and the guarded `apply-schema-migrations.js` path, then require the ledger to be current. Do not run `npm run db:migrate` or `scripts/migrate-database.js` against production.
6. Confirm live workspace/team/user IDs and role scope.
7. Run the full automated suite and browser harness against an isolated production-like PostgreSQL environment.
8. Apply migration 040, then 041, and verify that the Closed Lost to Not Interested cutover creates no notification rows, browser rings, or delivery storm before applying migration 042.
9. Deploy during the maintenance window.
10. Smoke test login, All Leads, Customers, Follow-ups, task save/history, Reports, CSV, agent drill-down, and mobile sidebar.
11. Monitor API errors, database errors, notification outbox, and response times before reopening normal CRM use.

## Remaining non-blocking cleanup

- Legacy report declarations remain in the source behind the active implementation. They are overridden and do not execute, but can be removed in a later maintainability pass.
- The Goals screen is removed from active navigation/routing, while some compatibility code remains. A separate removal pass can delete unused code after confirming that no historical links or APIs depend on it.

## Deployment status

No commit, push, database migration, or server deployment was performed as part of this release gate.
