# KPI final 34-column layout and meeting pie chart — goal-based QA

## Approved scope

The six expandable KPI sections show exactly 34 metrics (7 Leads, 3 Calls, 8 Meetings, 5 Messages, 4 Follow-ups, 7 Closed Won). The report remains in the authenticated Aureum CRM shell. Do not change Recent/Next Task tags, leads, history, permissions, financial activation or database migrations. Preserve internal reporting facts and evidence for data integrity. The production baseline is `bb39555c24329a9da1b6b351d5bf72dab080f2d1`.

| Group | Final visible metrics |
| --- | --- |
| Leads | Total Leads; Assigned Leads; Worked Leads (Intake); % Lead Worked; ART % on New Leads; Overdue; Not Interested |
| Calls | Total Call; Answered; Not Answered |
| Meetings | Total Meetings; Done; Attempt; Company; Outside; Video Meeting; Meeting Scheduled; Meet Client |
| Messages | Total Messages; WhatsApp; SMS; Email; Catalogue |
| Follow-ups | Total Next Tasks; Follow-up Scheduled; Pending Tasks; Overdue Tasks |
| Closed Won | No. of Sales; Value of Sales (PKR); Target Sales (No.); Target Value (PKR); Target % (Sales); Target % (Value); Target Achieved |

## Goals and acceptance criteria

1. **Final layout:** six sections; correct labels, counts and order; collapsed/expanded states, agent totals, evidence, and CSV use agreed visible metrics. Hidden denominator and historical/unclassified evidence remain authoritative. No hero KPI cards.
2. **Task state mapping:** Answered and Not Answered use canonical recorded outcome classifications, not duplicated Connected/Attempt columns. Unknown historical state stays unclassified; Total Call remains all recorded calls. Meeting performance is distinct from scheduling. Overdue Tasks counts canonical latest unresolved, past-due next tasks, not raw duplicate legacy rows; the latest-task-per-lead invariant means it may equal the Leads Overdue count.
3. **Meeting pie chart:** chart from the same current authorized reporting snapshot and filters; mutually exclusive completed modes, failed attempts and unclassified records. The performed total must reconcile to slices, excluding scheduling events. No synthetic or implied zero where measures are unavailable. Show partial evidence explicitly; use readable legend, counts, keyboard/readable chart description and responsive layout.
4. **Runtime compatibility:** current-period auto refresh, dates/agent scope, read-only drilldown, CSV export, HR/company scope, financial gates, Activity/Working and CRM global lifecycle remain consistent. No production DB mutations or schema changes.
5. **Validation:** run focused KPI unit and integration assertions; full CRM test suite and syntax checks; verify synthetic browser QA chart and exact expanded headings, with no real data used locally. Confirm release separately before any production deployment.

## Verification results

- **Focused KPI / regression QA:** PASS, 106 tests (64 backend, runtime and KPI E2E; 42 frontend and responsive), 0 failed, 0 skipped. Includes exact ordered column keys and headers, CSV headers/statuses, all 52 internal facts, evidence permissions, scope and date isolation, independent relational reconciliation, verified financial gating, overdue task deduplication, and meeting chart available/partial/empty/unavailable/inconsistent states.
- **Local browser QA:** PASS on synthetic relational fixtures only (no production access). Dark and light themes inspected visually; 11 performed meetings split Company 3, Outside 3, Video 2, Attempt 3, Unclassified 0. Selecting Agent A and applying the filter changed the chart to 5 meetings (1, 2, 1, 1, 0 respectively). All 34 headings verified with Expand all. The percentages are independently rounded for display.
- Lead coverage chart evidence drawer regression was found and corrected; the existing keyboard and read-only evidence regression test now passes. Hidden calculation metrics remain accessible as scoped evidence, not extra visible columns.
- **Full CRM regression:** PASS. `npm run check` passed; `npm test` completed with 776 tests, 773 passed, 0 failed, 3 pre-existing opt-in/live/browser skips. Initial full test run identified one stale assertion expecting the now-hidden lifecycle `won` metric as a displayed column; test updated to assert the independent exact new contract and preserve the unshown lifecycle metric. All 12 Activity UI tests passed and the full suite was rerun successfully.
- No GitHub push, production deployment, or production data changes occurred during the local QA checkpoint.

## Final release gates (authorized 22 December 2026)

| Gate | Acceptance condition |
| --- | --- |
| G1: Scope lock | Exact 34 visible KPI metrics; same scope and formulas; meeting breakdown reconciles to performed meetings; no unrelated files or schema changes. |
| G2: Quality | Local 773 passed / 0 failed / 3 pre-existing skipped; PR CI on the reviewed exact commit must pass before merge. |
| G3: Publish | Dedicated branch and PR against the verified `main` baseline; review changed filenames and head SHA. |
| G4: Deploy | Explicit `[deploy-vps]` reviewed merge; require-current migration mode; protected production verification, exact release SHA and healthy cutover. Do not enable migration or finance gates. |
| G5: Live read-only verification | Verify actual portal KPI headings and meeting chart, compare totals to the filtered selected-scope snapshot, check status and existing UI. No synthetic production records. |
| G6: Release safety | If readiness fails, established VPS workflow restores previous healthy container; stop and investigate rather than changing unrelated systems. Retain prior reviewed release as rollback reference. |

GitHub workflow and production verification are release-time gates; local tests do not assert live deployment success.