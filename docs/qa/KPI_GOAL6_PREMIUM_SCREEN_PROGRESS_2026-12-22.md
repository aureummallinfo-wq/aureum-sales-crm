# Goal 6 - Premium KPI report screen and local QA (22 December 2026, PKT)

## Scope and decisions

Local isolated candidate based on `19a6c8256e0b9e0d5c58354b643e68e8a85d9c82`. The approved premium prototype is connected to the dedicated KPI API; no hero KPI cards, no prototype sample totals, no write actions in the report. Production financial candidates remain off and proposal-only; no production data, schema migration, credentials, GitHub or VPS operation was used.

- Real `/reports/kpi` runtime route, report navigation and existing Users deep-link integration. KPI filters are isolated from Activity/Working query state. Back/forward uses the correct report section and selected filters. Users-to-KPI action closes the previous drawer and respects permissions. Date and multi-agent edits are staged until Apply; Reset returns to the current month and permitted scope. The applied date range and actual report timestamp are shown; empty/error/permission states do not fabricate data or retain a stale report.
- Approved matrix orientation: agents down rows, Leads/Calls/Meetings/Messages/Follow-ups/Closed Won across grouped columns. Six independent plus/minus group controls; collapsed compact metric summaries, expanded detail, sticky first column, header and total; horizontal overflow is confined to the matrix. All 51 canonical metrics and approved labels remain available. Historical or unverified values are distinct from zero and N/A; totals are server-calculated rather than percentages averaged on the client.
- Lead coverage bars and performance trend from the real response, not fixed visual sample data. Accessible daily trend slider (pointer, touch and keyboard Home/End/arrows), exact daily values, tabular alternative, and theme-aware canvas repaint. Light/dark paths and narrow layout use scoped CSS; no replacement of the CRM shell or unrelated report screens.
- Snapshot-bound evidence drawer is read-only, with loading/paging, stale data clearing, keyboard focus trap, Escape and focus return. Aggregate-only HR has no agent-level evidence or selector and no protected finance. CSV uses the authenticated scoped host, verifies the exact report snapshot header, content type and current session, and only then downloads a Blob. The server's exact KPI export route exposes the snapshot header through existing allowlisted CORS, without changing auth/CSRF or activating financial sources. No sample fallback or bypass.

## Actual local browser QA (Chrome)

`src/tests/helpers/kpi-browser-qa-server.js` and `kpi-browser-qa.html` form a loopback-only developer QA harness: real production report module/CSS and actual relational KPI API backed by disposable PGlite schema/fixture, with a visibly labelled test-only role and finance switch. It is not a production route or deployment artifact, does not access a live database, and is only intended to run locally. Synthetic records were created for the browser check.

Observed checks:
- Desktop dark and light report, actual two chart panels, compact matrix, wide expanded Leads with horizontal scroll inside table, sticky total. Six group labels visible; no legacy hero cards. Scope and Pakistan timestamp displayed.
- 390 CSS-pixel viewport: document and body measured 375px (scrollbar allowance), chart 331.6px, matrix scroll viewport 330px versus 1080px table. Filters stacked in two columns, charts in one column, sticky first/total cells preserved. Responsive layout and overflow containment inspected. Desktop size restored after test.
- Total call evidence opened, value 57 on the synthetic fixture, first page 25 records, next page 50 cumulative, Escape closed the drawer and restored focus to the originating total-call cell. Evidence remains read-only.
- Staged multi-agent picker left URL unchanged until Apply. Selecting only Agent A returned one row, 27 calls and 88.6% coverage (31/35) with corresponding totals. Keyboard trend selection changed the date from 22 to 21 December with correct visible and accessible daily values.
- Verified historical fixture period (January 2025) showed one sale for PKR 1,250,000.09, quantity target 8, value target PKR 8,000,000, quantity attainment 12.5%, value attainment 15.63% and Below target. Historic lead stock remained unavailable. Values are synthetic test facts, not live Aureum sales or targets.
- Browser CSV download event was observed; browser did not supply a local downloaded file path, so no independent browser file-content verification is claimed. Real relational API and unit tests verify CSV values and snapshot reconciliation separately.
- HR aggregate-only: zero agent rows, zero metric detail buttons, no agent selector, no financial values. A simulated network error removed the matrix and showed actionable retry without stale data. Temporary browser page closed and viewport override reset.

## Outstanding release gates

Goal 6 local implementation and functional QA are distinct from user visual approval of the actual production shell or real data. The full authenticated CRM deployment in staging, real production data reconciliation, authoritative sales/target source policy, migration/activation review, full test/CI and production rollback-ready release remain Goal 7 work. No live production financial figures are implied. Keep historical coverage and unavailable financial sources honest.

## Combined regression

- Combined report, route and permission unit regression: **194/194 PASS**, including 29 KPI UI tests and 14 new focused KPI runtime contracts.
- Combined real relational/synthetic schema and existing security, Follow-up and Sales Activity end-to-end regression: **16/16 PASS**.
- **210 distinct targeted automated tests passed; 0 failed, 0 skipped.** `npm run check` and the local browser QA server syntax check passed. Actual browser interaction observations above are separate, not counted as extra automated tests.
- No full CRM CI, live finance data, production load, or staging full-shell/release verification is claimed. Code and test evidence remain local.
