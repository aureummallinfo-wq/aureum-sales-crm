# KPI Report - implementation checkpoint (21 December 2026, PKT)

## Scope and safety
- Baseline verified against GitHub main: 19a6c8256e0b9e0d5c58354b643e68e8a85d9c82.
- Original checkout has substantial unrelated uncommitted changes. The implementation was built on an isolated archive of that exact release. No changes to the original checkout, production database, GitHub, or VPS.
- All six approved expandable KPI groups and their 51 metric definitions exist. Availability is explicit: unavailable, partial, not applicable, available. Do not read an unavailable value as zero.
- No new migration in this checkpoint. Actual deployed VPS revision and production data readiness remain unverified.

## Goal status
| Goal | Checkpoint |
|---|---|
| 0: Safe baseline and data sources | GitHub main verified; isolated archive verified. VPS/schema and financial sources still need verification. |
| 1: Canonical domain | Implemented; 10 goal-based domain tests passed. |
| 2: Relational facts | Implemented scoped lead, activity/terminal and schedule facts using canonical lead activity events, not mirrored copies. Schema-backed tests passed. Some historic state and schedule history are partial/unavailable, not synthesized from current mutable state. |
| 3: Verified sales facts | Blocked on a verified unit-sale transaction ledger and production schema/data audit; sales count/value/average N/A. Closed Won opportunity metric is separate. |
| 4: Sales targets | Calculation logic implemented/tested against explicit fixture facts. Authoritative configured quantity/value targets and target history not verified; production-facing target values/achievement N/A. |
| 5: API/CSV | Implemented read-only scoped summary, snapshot-bound paged evidence and CSV. Reject unauthorized, stale, invalid or oversized requests. Memory mode fails closed with no sample fallback. |
| 6: Screen | Implemented approved KPI report chart/graph, six expandable groups, agent/date filter, evidence and CSV. No hero cards. UI unit/legacy Activity UI regression tests passed; visual QA pending (local Chrome launch failed). |
| 7: QA/release | Targeted automated QA passed (see below); full system suite, live browser and deployed revision verification not yet complete. No push/deployment. |

## Correctness rules
- % Lead Worked = distinct worked eligible leads since inception / distinct eligible leads since inception × 100. Canonical Not Interested and legacy Closed Lost are excluded from BOTH numerator and denominator; closed-won leads stay eligible.
- New-lead ART uses first qualifying performed action within 24 hours, measured from lead receipt, not scheduling or a lifecycle tag. Unworked/new leads are disclosed separately. PKT dates use inclusive days with a half-open UTC interval plus snapshot cutoff; selected activity range max 366 days; lifetime coverage has no selected-start restriction.
- Authority: manager/project manager team scope, super admin authorized company scope, HR aggregate only, sales agent denied. Actual actor credited for performed events; current permitted owner for lead pool. No hidden cross-team historic details.
- Performed calls, meetings and messages are distinguished from scheduled tasks; terminal status changes do not count as work. Unknown classifications remain explicit; no fabricated history.
- Signed-in users receive snapshot-bound, read-only evidence, no free-text remarks or private contact data. CSV matches snapshot and guards spreadsheet formula injection.

## Targeted QA completed
- npm run check: PASS.
- KPI calculation tests: 10/10 PASS.
- KPI API unit tests: 6/6 PASS.
- KPI UI + existing Activity UI: 19/19 PASS (7 new KPI UI and 12 legacy Activity UI).
- Schema-backed PGlite repository and API integration: 1/1 PASS (actual release migrations, authorized source-backed totals, deduplication, evidence, CSV, scope, HR aggregate, stale detection).
- Existing Follow-up/Activity/Security end-to-end tests: 7/7 PASS.
- KPI nonrelational/memory failure behavior: 1/1 PASS.
- Local headless Chrome could not launch; visual parity and live browser control are NOT validated.
- Test data are fixtures in a locally isolated test environment, not production sales or agent results.
- Final combined report/route/permission unit regression: 96/96 PASS. These include the domain, API, and UI unit tests already listed (not additive).
- Total distinct tested cases: 105 passed (96 unit + 7 existing E2E + 1 schema-backed repository/API integration + 1 memory failure E2E).

## Remaining release gates
1. Confirm live VPS and schema revision; reconcile with concurrent CRM work.
2. Validate sales transaction ledger, cancellation/booking rules, quantity/value targets and working-day/proration source with Sales Director; do not substitute budget or arbitrary goals.
3. Complete live-data read-only reconciliation, browser rendering and full regression/CI.
4. Review patch, create clean integration branch, merge approved changes and deploy only with explicit instruction. Retain rollback point and verify health.
