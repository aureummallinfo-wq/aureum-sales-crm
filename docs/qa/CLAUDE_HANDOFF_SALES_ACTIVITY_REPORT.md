# Claude Handoff: Sales Activity Report and CRM Theme Requirements

**Prepared:** 8 December 2026
**Project:** Aureum Sales CRM
**Scope:** Local Sales Activity Report, hourly activity section, agent drill-down, manager remarks/coaching, and visual theme alignment
**Deployment boundary:** Local workspace only. Do not push, deploy, or apply a production database migration without a separate explicit request.

## 1. Purpose

Use this handoff to continue implementation and QA of the CRM Sales Activity Report. The report must use real CRM source data, preserve existing permission boundaries, follow the Aureum CRM visual system, and remain usable at desktop, tablet, and mobile widths. Treat the status below as the current local baseline; inspect the actual branch before editing because the files may have changed since this document was prepared.

## 2. Product requirements

| ID | Requirement | Acceptance criteria | Current status |
|---|---|---|---|
| R1 | Goal-based Sales Activity Report | Report explains sales activity and next-contact performance; shows summary KPIs and an agent-wise performance table. | Implemented locally; API/UI tests pass. |
| R2 | Source-backed data | Derive values from CRM leads, follow-ups, and recorded lead activities. Do not add fabricated or hard-coded business metrics. Identify the source and metric version in the response. | Implemented in local report domain and relational API. Verify production repository parity before release. |
| R3 | Date and scope filters | Support all dates, today, yesterday, tomorrow, this week, this month, last month, and custom range; team, agent, lead status/source, follow-up status, client type, and city. Invalid custom ranges must fail with a field-specific error. | Implemented and covered by domain/API tests. Browser interaction still needs visual verification. |
| R4 | Consistent date boundaries | Interpret report dates in `Asia/Karachi`, convert to UTC using an exclusive end bound, and display the timezone/freshness on the report. | Implemented and covered by tests. |
| R5 | Core performance measures | Include assigned leads, distinct contacted leads, contact coverage, ART% (first-response SLA success within 24 hours), overdue follow-ups, Closed Won, Not Interested, and activity volume. Keep the agreed canonical status taxonomy. | Implemented locally. Product decision remains open for ART% when there are no eligible responses; current domain returns 0.0. |
| R6 | Agent accountability table | Show Agent, Assigned, Contacted, ART%, Overdue, Closed Won, Not Interested, Last Activity, and a detail action. Allow sorting on supported columns; put overdue work first by default and highlight overdue counts in red. | Implemented locally; API/smoke tests cover sorting and fields. Rendered alignment is not yet visually signed off. |
| R7 | Agent drill-down | Selecting an agent opens a report detail view with overview, leads, customers, follow-ups, and activity. Preserve report filters and the caller's permitted team scope. | Implemented and smoke-tested at API level. Verify filter parity and the visual drawer in a reachable browser. |
| R8 | Hourly activity below the report | Show calls, meetings, messages, visits, follow-ups, and totals by hour, for the configured Pakistan operating window (11:00–21:00; bucket labels 11 AM through 8 PM). Use the same selected report scope and source activities. | Implemented and API smoke-tested. Confirm the business meaning of end time with the CRM owner if 9 PM should have its own bucket. |
| R9 | Export | CSV must use the same filters and source snapshot as the on-screen report, include the agreed columns, identify the snapshot, and escape commas, quotes, newlines, and Unicode safely. | Implemented locally; smoke test verifies response, headers, columns, and snapshot ID. Add/confirm an explicit escaping fixture if shared CSV tests do not already cover it. |
| R10 | Permissions | Company-capable roles see company scope; Sales Managers see their team; unauthorized Sales Agents cannot read or export the manager report. Do not rely on UI hiding alone. | API permission tests pass locally. Recheck production and relational adapter parity. |
| R11 | CRM visual system | Match the existing Aureum CRM surfaces: navy navigation, cream page background, white/paper cards, gold accent, shared borders, typography, and established success/warning/error colors. Respect both light and dark appearance settings. | Shared token styling and automated CSS contracts are implemented. Pixel-level browser inspection remains outstanding. |
| R12 | Responsive layout and alignment | At tablet/mobile widths, header actions and KPI cards must wrap/stack without clipping. Wide data tables must scroll inside their own container; the agent column/header should remain usable. Coaching forms and cards must reflow. | Responsive CSS exists and static contracts pass. Actual viewport inspection remains outstanding. |
| R13 | Freshness behavior | Refresh/filter changes must query a fresh snapshot and stale responses must not overwrite the latest selected filter state. State clearly whether updates are refresh-driven or pushed live. | The current report fetch uses zero cache TTL and refreshes on filter/manual refresh. It is not a WebSocket/push real-time report. Do not describe it as continuously live unless push or polling is implemented and tested. |
| R14 | Manager remarks/coaching | Manager can attach an action to an agent, metric, priority, due date, and report snapshot; status changes are validated, persisted, audited, and notify the assigned agent. | Local backend, migration, manager UI, notification, and tests exist. The assigned agent still lacks a visible acknowledgement screen/control; this is a release blocker for the complete workflow. |
| R15 | No regressions to CRM | Keep existing navigation, theme, roles, mobile behavior, report permissions, and CRM screens working. | Full local automated suite passed; continue focused/full regression runs after changes. |

## 3. Local implementation baseline

The following implementation is present in the local worktree:

- `backend/report-domain.js` — canonical activity taxonomy, filter validation, Karachi date bounds, 24-hour response SLA calculations, hourly buckets, and deterministic agent sorting.
- `backend/crm-api-server.js` — report snapshot, agent detail, export, and manager coaching API routes for the local/test server path.
- `backend/db/relational-api.js` — relational report query and route integration with role/team scope.
- `backend/db/neon-repository.js` — source queries and manager coaching persistence for the Neon-backed repository.
- `db/migrations/042_manager_coaching_actions.sql` — local migration definition for coaching actions/history/acknowledgement support. It has not been applied to production.
- `frontend/team-chat-reports-agents.js` — report filters, summary cards, sortable table, agent detail drawer, activity mix, follow-up health, hourly activity table, CSV action, and manager coaching interactions.
- `frontend/aureum-design-system.css` — report/hourly/coaching layout rules, responsive breakpoints, shared Aureum theme tokens, and dark theme adjustments.
- `frontend/index.html` — local cache-busting versions for the report script and design-system stylesheet.
- `src/tests/unit/reports/` and `src/tests/e2e/` — report domain, UI contract, theme contract, API, and smoke coverage.

### Visual theme mapping

| CRM role | Shared token or treatment |
|---|---|
| Main text | `--ink` |
| Secondary text | `--muted` |
| Page/background surfaces | `--cream`, `--paper` |
| Borders | `--line` |
| Primary highlight | `--gold` / gold-tinted gradients |
| Positive, warning, overdue | `--green`, `--amber`, `--red` and matching pale states |
| Dark appearance | Explicit report/header/hourly overrides use the existing `html[data-theme="dark"]` mode |

The design intent is to reuse the CRM's existing palette. Do not introduce a second, report-only palette or hard-code unrelated surface colors where a shared token exists.

## 4. QA evidence from the current local baseline

| Check | Result |
|---|---|
| `npm run check` | Passed |
| `npm run smoke:report` | 2 passed, 0 failed |
| `npm test` | 340 passed, 0 failed, 3 skipped |
| Theme contract tests | Passed as part of the full suite |
| Local browser visual check | Blocked: browser connection to `127.0.0.1:4180` timed out / socket access was denied in this environment |
| Production comparison | A live CRM page was inspected as a palette reference, but its deployed Reports page is older than this local implementation and cannot validate these local changes |

The three skipped tests are reported by the existing test harness. Confirm their current skip reasons before treating them as acceptable release exclusions.

## 5. Known gaps and risks to resolve

1. **Rendered alignment is unverified.** Open the local report in a browser that can reach the app. Inspect desktop, tablet, and mobile widths. Check overflow, sticky headers/columns, action buttons, drawer positioning, theme toggle, and empty/loading/error states.
2. **Real-time wording must be accurate.** Current behavior obtains a new server snapshot on refresh/filter; there is no demonstrated push stream or periodic auto-refresh for this report. Implement and test polling/push only if the owner requires continuous updates.
3. **Agent acknowledgement UI is missing.** The backend supports acknowledgement, but the assigned agent cannot currently read/acknowledge coaching actions through a visible CRM screen. Add a role-safe entry point and UI, then test manager-to-agent lifecycle end to end.
4. **Drill-down filter parity needs browser verification.** Ensure date, team, agent, and relevant filters remain consistent from the table into the agent detail endpoint and displayed metrics.
5. **ART% zero denominator needs a product decision.** Prefer displaying `—` with explanatory text/tooltip when no qualifying first response exists, rather than implying a measured 0% SLA result. If changed, update API/UI tests and export definitions consistently.
6. **CSV escaping needs explicit evidence.** Add a fixture containing commas, quotes, embedded newlines, and Unicode unless an existing shared test proves this path.
7. **Hourly operating-window boundary needs confirmation.** Current data buckets represent hours 11 through 20, with 21:00 as the exclusive boundary. Confirm this is the intended 11 AM–9 PM convention.
8. **Renderer duplication/code clarity.** `frontend/team-chat-reports-agents.js` contains legacy and goal-based `renderReports`/`loadReports` declarations; the later declarations currently take precedence. Review safely and consolidate if possible without breaking other report integrations.
9. **QA document count drift.** `docs/qa/MANAGER_COACHING_ACTIONS_QA.md` still records the earlier full-suite count (336 passed). Update it to the latest verified count after confirming the current test run, or make it clear which commit it describes.
10. **Live-data reconciliation is pending.** Compare a known date/team/agent sample against the operational CRM and reconcile counts before release. Do not use synthetic test values as business sign-off.

## 6. Work instructions for Claude

1. Read this handoff, `docs/qa/SALES_ACTIVITY_REPORT_GOAL_BASED_QA.md`, `docs/qa/MANAGER_COACHING_ACTIONS_QA.md`, and the actual current code before editing.
2. Inspect `git status` and `git diff` first. Preserve unrelated user changes. This workspace may contain uncommitted CRM work beyond the report feature.
3. Keep all changes local. Do not commit, push, deploy, or run a production migration.
4. Resolve the gaps in Section 5 in priority order. First establish a reachable local browser preview and complete desktop/tablet/mobile visual QA; then implement any confirmed visual corrections and the agent acknowledgement UI.
5. Keep the existing CRM theme tokens as the source of truth. Fix layout/overflow issues at their owning component and responsive breakpoint rather than applying broad global CSS that can shift unrelated CRM screens.
6. Use source-backed data only. Keep role/team scoping and filter behavior enforced server-side. Ensure the main report, hourly section, drill-down, and CSV all reflect the same filters and metric definitions.
7. Add or update tests for every changed behavior. At minimum rerun `npm run check`, `npm run smoke:report`, and `npm test`; report pass/fail/skip totals and any environment blockers.
8. Update the QA documents with evidence from the new run. Separate automated checks from visual browser checks and live-data reconciliation.
9. Do not claim “fully real-time,” “visually verified,” or “release ready” unless the corresponding behavior was actually exercised and documented.

## 7. Completion definition

The work is ready for review only when all of the following are true:

- [ ] The Report and hourly Activity section visually match the CRM theme in light and dark mode.
- [ ] Desktop, tablet, and mobile checks show no clipping, overlap, broken sticky behavior, or misaligned controls.
- [ ] Filters, clear-all, sorting, refresh, drill-down, CSV, and empty/error states work in a browser.
- [ ] Main report, drill-down, hourly activity, and CSV agree for the same filter scope and snapshot.
- [ ] Scope and permissions are verified for Super Admin, Sales Manager, Project Manager/HR as intended, and denied for Sales Agent where appropriate.
- [ ] Agent-facing coaching action read/acknowledgement workflow is visible and tested, if coaching remains in this release scope.
- [ ] ART% denominator behavior and hourly boundary are confirmed and documented.
- [ ] Known-data reconciliation is complete.
- [ ] Syntax, smoke, focused, and full regression checks pass, with skip reasons stated.
- [ ] QA documentation reflects the exact current code/test state.
- [ ] All work remains local until the owner separately authorizes publication or deployment.

## 8. Suggested first task prompt

> Continue the Aureum CRM Sales Activity Report using `docs/qa/CLAUDE_HANDOFF_SALES_ACTIVITY_REPORT.md` as the acceptance contract. Inspect current local changes before editing. First make the local preview reachable and perform visual QA of the Report and hourly Activity section in desktop/tablet/mobile and light/dark modes against the existing CRM theme. Fix only confirmed alignment/theme issues. Then address the missing agent-facing coaching acknowledgement UI and the other prioritized gaps in the handoff. Keep changes local; do not commit, push, deploy, or apply production migrations. Run `npm run check`, `npm run smoke:report`, and `npm test`; update the QA documents with exact evidence and clearly separate automated results from visual/live-data checks.
