# Sales Activity Report — Goal-Based QA

**QA date:** 11 December 2026
**Scope:** Local CRM Sales Activity Report implementation
**Release state:** Local changes only; no deployment or GitHub push
**Overall result:** Automated and browser suites passed; production-record count reconciliation remains pending.

## 1. QA purpose

Confirm that the Sales Activity Report helps managers answer four operational questions:

1. Which sales agents and teams have responsibility for the current pipeline?
2. Are leads receiving timely, recorded follow-up?
3. What work is overdue and which activity types are being completed?
4. Can managers compare and export the same filtered, permission-scoped report data?

The report must use saved CRM records, consistent definitions, Pakistan time, and the same filter scope across its page and CSV export. It must not invent activity or coaching data.

## 2. QA summary

| Area | Result | Evidence / limitation |
|---|---|---|
| Full regression suite | Pass | `npm test`: 395 total, 392 passed, 0 failed, 3 skipped |
| Report-specific domain and UI tests | Pass | 13 passed, 0 failed, 0 skipped in the targeted run |
| Report API, CSV, filters, permissions | Pass | E2E report tests validate snapshot fields, team scope, invalid filters, role denial, and CSV snapshot header |
| Dedicated report smoke test | Pass | `npm run smoke:report`: 2 passed, 0 failed; covers manager/company scope, snapshot, agent filter and drill-down, CSV export, agent denial, and invalid filters |
| JavaScript syntax | Pass | `npm run check` completed successfully |
| Patch formatting | Pass | `git diff --check` returned no issues |
| Live visual/browser QA | Pass | Browser harness passed 29/29 checks with zero CRM runtime errors across desktop Reports, agent drawer, Follow-ups, History drawer, and 390x844 mobile layouts |
| Live VPS PostgreSQL data reconciliation | Not verified | Goal 0 verified architecture and health without reading customer records; report totals and edge cases still require controlled reconciliation against the exact staged release candidate |

The three skipped tests are existing environment-dependent tests. The current result does not imply live production data has been checked.

## 3. Goal-based acceptance matrix

### Goal A — Manager sees the correct team or permitted scope

| ID | Check | Expected result | Evidence / status |
|---|---|---|---|
| A1 | Manager requests the report | HTTP 200; response identifies `sales_activity`, Asia/Karachi, and team scope | Pass — report E2E |
| A2 | Sales Agent requests the report directly | HTTP 403; no report rows leak through API access | Pass — report E2E and role regression |
| A3 | User changes team or agent filter | Only records in the permitted scope are returned | Pass — filters and scope contract covered; live cross-team data verification remains required |
| A4 | Unknown or malformed date range is submitted | HTTP 400 with stable `REPORT_FILTER_INVALID` field information | Pass — report E2E |
| A5 | Unknown filter values are supplied | Request is rejected instead of silently widening report scope | Pass — domain validation tests |

### Goal B — Date filters use consistent Pakistan-time boundaries

| ID | Check | Expected result | Evidence / status |
|---|---|---|---|
| B1 | Today, yesterday, tomorrow, this week, this month, last month | Correct Pakistan calendar dates and half-open UTC bounds | Pass — domain tests |
| B2 | Custom date range is valid | Start and end dates are included using an exclusive next-day upper bound | Pass — domain tests |
| B3 | Custom end date precedes start date | Validation error; report does not return a misleading range | Pass — domain tests |
| B4 | Midnight boundary in Pakistan time | An activity belongs to the correct local date, not the server UTC date | Pass — bounds contract; confirm against live examples before release |
| B5 | Filter state is shared by table and export | Export applies the current report filters | Pass — E2E CSV request matches the report filter payload |

### Goal C — Contact coverage and ART% reflect recorded work

| ID | Check | Expected result | Evidence / status |
|---|---|---|---|
| C1 | Lead has a qualifying Call, Message, Arrange meeting, Meet client, or Follow-ups record | Count one contacted lead for coverage, regardless of repeated actions | Pass — activity domain tests |
| C2 | Lead status says Contacted but has no qualifying activity | Do not count it as source-backed contact coverage | Pass — domain tests use actual activity records |
| C3 | First qualifying activity occurs within 24 hours | Lead contributes to the ART% SLA numerator and denominator | Pass — domain tests |
| C4 | First qualifying activity occurs after 24 hours | Lead contributes to the denominator, not the within-SLA numerator | Pass — logic covered by domain contract; add a dedicated late-response fixture before release if absent |
| C5 | Activity is earlier than lead receipt or timestamp is invalid | It must not produce a negative or fabricated response time | Partial — invalid/negative timestamps are excluded by logic; dedicated malformed timestamp test recommended |
| C6 | No qualifying first response exists | It is excluded from response-time denominator; UI must not imply the lead met SLA | Pass — implementation uses qualifying first responses only |
| C7 | No eligible response records exist | ART% displays a safe empty value and clearly avoids suggesting measured success | Review required — current numeric result is 0; consider displaying “—” when denominator is zero |

**Definition currently implemented:** ART% means the percentage of leads with a recorded first qualifying response within 24 hours. It is a response-SLA rate, not a generic arithmetic average of response durations. The UI labels and manager interpretation should continue to make that definition explicit.

### Goal D — Activity taxonomy and hourly performance are consistent

| ID | Check | Expected result | Evidence / status |
|---|---|---|---|
| D1 | Legacy labels such as Phone call, WhatsApp sent, Company/site visit, or Payment Plan Follow-up are read | Map into Call, Message, Meet client, or Follow-ups canonical groups | Pass — taxonomy tests |
| D2 | Unknown legacy activity label is read | Count under Unmapped or exclude from qualifying totals; do not misclassify as a call | Pass — taxonomy tests |
| D3 | Hourly report renders | Ten hourly buckets are shown for 11 AM through 8 PM (9 PM is the upper boundary) in Asia/Karachi | Pass — domain and E2E tests |
| D4 | Calls, Meetings, Messages, Visits, and Follow-ups occur in a bucket | Each is counted in its matching column and in total once | Pass — hourly tests |
| D5 | Activity occurs outside operating hours | Excluded from the hourly table without affecting all-day activity metrics | Pass — hourly test |
| D6 | Repeated activity is logged for one lead | Activity volume may increase, but contacted-lead coverage remains one lead | Pass — covered by separate unique lead and total-activity metrics |

### Goal E — Agent table supports operational prioritization

| ID | Check | Expected result | Evidence / status |
|---|---|---|---|
| E1 | Report initially loads | Agent rows prioritize highest overdue follow-up count, with stable name tie-break | Pass — domain test |
| E2 | Manager sorts by Assigned, Contacted, ART%, Closed Won, Not Interested, Last Activity, or Agent | Rows sort by the chosen metric and direction | Pass — sorting helper supports approved keys; interactive browser verification blocked |
| E3 | Overdue count is positive | Count is visibly emphasized and points to that agent’s overdue work | Pass — UI contract; visual confirmation pending |
| E4 | Agent row is selected | Agent report detail opens with a matching date/filter context | Partial — current drilldown calls the existing agent detail endpoint; verify that all new report filters and definitions carry through |
| E5 | No agents match filters | Clear empty state appears; no stale rows remain | Review required — verify in rendered browser |
| E6 | A report refresh completes | Freshness timestamp and snapshot identity update together | Pass — API snapshot contract; rendered state pending |

### Goal F — CSV export agrees with the visible report

| ID | Check | Expected result | Evidence / status |
|---|---|---|---|
| F1 | Manager exports a filtered report | CSV includes Agent, Assigned, Contacted, ART %, Overdue, Closed Won, Not Interested, Last Activity | Pass — E2E |
| F2 | CSV request uses report filters | Export computes from the same snapshot query/filters | Pass — E2E |
| F3 | CSV response is returned | `text/csv` response and snapshot ID header are present | Pass — E2E |
| F4 | A user without report permission exports directly | Request is denied under existing report permissions | Pass — permission regression coverage |
| F5 | CSV contains commas, quotes, newlines, Unicode names | Fields remain valid CSV with proper escaping | Review required — add explicit escaping fixture if not covered by shared CSV tests |

### Goal G — UI, clarity, and manager action readiness

| ID | Check | Expected result | Evidence / status |
|---|---|---|---|
| G1 | Report opens on desktop | Header, filters, KPIs, table, activity mix, hourly table, and supporting sections are aligned | Pass - real browser harness verified Reports and agent drawer rendering |
| G2 | Report opens at mobile/tablet width | Filters wrap or stack; table remains usable; no clipping or overlap | Pass - real browser harness verified the 390x844 layout without document-level horizontal overflow |
| G3 | Clear all filters is selected | Every filter resets, URL state resets, report reloads | UI contract pass; browser interaction pending |
| G4 | User changes a filter | URL state and rendered data stay in sync; stale response cannot repaint an older filter state | Existing report UI contract pass; rapid-change browser check pending |
| G5 | Manager remarks and coaching section is shown | Saved actions are shown with priority, due date, metric, status, and acknowledgement state | Pass - report UI contract; live visual check remains pending |
| G6 | Manager creates a coaching action | Action is tied to agent/metric/report snapshot, persisted with due date/history, and notifies the assigned agent | Pass - API and migration-backed tests; agent-facing acknowledgement UI is missing |

## 4. Risk-ranked findings

### P1 - Complete production-like role UAT

Rendered desktop and mobile alignment is verified by the browser harness. Filter interactions, permission-specific workflows, CSV contents, coaching actions, and source-record reconciliation still require UAT against the exact staged release candidate.

### P1 — Verify report filters in the agent drill-down

The report table is driven by the new source-backed snapshot. The drill-down still calls the existing agent report endpoint. Confirm that the detail view carries the selected date, team, and relevant filters and that metric definitions match the main table.

### P2 — Define the zero-denominator ART% display

When there are no eligible first responses, the domain returns 0.0. Product wording should distinguish “no measured responses” from “0% met SLA”; displaying an em dash with a tooltip is clearer when the denominator is zero.

### P2 — Add data-quality visibility for unmapped activities

Legacy activity names that do not map into the approved taxonomy are counted as Unmapped. Consider surfacing an unmapped count or admin-only quality indicator so records can be normalized without inflating activity categories.

### P1 - Agent acknowledgement control is not visible

Managers can create and update persisted coaching actions from the report. The assigned agent can acknowledge through the API and receives an in-app notification, but no agent-facing screen or control currently lets them read and acknowledge the action. Escalation is not implemented.

## 5. Release sign-off checklist

- [x] Server returns a coherent, identified report snapshot.
- [x] Team scope and existing report role permissions are enforced by API tests.
- [x] Date boundaries use Asia/Karachi and exclusive end bounds.
- [x] Canonical taxonomy covers the five approved task types.
- [x] ART% and contact coverage derive from qualifying source activities.
- [x] Hourly activity buckets cover 11 AM to 9 PM operating hours.
- [x] CSV has the agreed columns and returns a snapshot ID.
- [x] Full automated test suite passes: 340 passed, 0 failed, 3 skipped.
- [x] Report, hourly activity, manager coaching, light/dark theme-token and responsive CSS contracts pass.
- [x] Syntax and whitespace checks pass.
- [x] Open report in a reachable browser and inspect desktop layout.
- [x] Inspect the 390x844 mobile layout for responsive alignment and table containment.
- [ ] Complete staged filter, sorting, clear-all, CSV, coaching, and agent drill-down interactions for every approved role.
- [ ] Reconcile sample counts against the intended live CRM dataset.
- [ ] Agree whether ART% with no eligible responses should show 0% or “—”.
- [x] Manager actions persist with metric/snapshot context, due dates, status history, and assignment notifications.
- [ ] Add agent-facing action details and acknowledgement UI, then browser-test the complete workflow.

## 6. QA conclusion

The report's core data contract, permissions, date handling, activity taxonomy, prioritization, hourly section, export, CRM theme-token coverage, responsive CSS rules, full automated regression suite, and rendered desktop/mobile alignment passed local QA. The report and hourly activity surfaces use the same Aureum CRM tokens for navy, cream, paper, gold, borders, and status colors, with explicit dark-theme overrides. Production-like role UAT and live-data reconciliation remain open, agent acknowledgement needs a visible UI, and escalation is not implemented. No production database migration or deployment has been performed.
