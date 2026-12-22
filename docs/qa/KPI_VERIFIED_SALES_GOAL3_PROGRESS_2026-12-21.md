# Goal 3 - Verified sales ledger candidate (21 December 2026, PKT)

## Decision and verified source readiness

The approved KPI report requires Closed Won opportunity count, separately from verified unit sales count, total agreed sales value and average sale value. The user delegated the recognition rule. Use an authorized independent Sales Administration **formal booking verification** as the sales recognition event. The initial booking verification date (Pakistan local reporting day) is when the transaction enters the KPI sales cohort; the original contractual booking effective timestamp remains recorded separately. Later verified amendments replace the full agreed amount; a verified void removes the sale at the applicable as-of cutoff. Rebooking requires a distinct transaction on the same canonical unit after void. A Closed Won lead, held unit, token, down payment, list price, generic goal, or customer budget is not financial evidence.

GitHub main remains 19a6c8256e0b9e0d5c58354b643e68e8a85d9c82. The released migration directory ends at 052 and contains no durable booking ledger. The separate original working checkout has an uncommitted inventory draft (050_inventory_module.sql conflicts with released HR payroll 050) and volatile inventory routes. Those are not authoritative financial sources and were neither altered nor imported. No production database schema, actual ledger coverage or deployed VPS revision was verified in this turn.

## Candidate architecture (not activated)

- db/proposals/verified-sales-ledger.sql: review-only proposal, intentionally **outside db/migrations**. Tenant-safe keys, registered canonical unit identity, exact agreed PKR, stable credited agent/team as recorded, matched lead/customer, independent recorder/verifier and provenance, audit/history, append-only amendments/voids, idempotent commands and unit locking. No inventory stock updates and no application/public database permission grants.
- backend/verified-sales-ledger-domain.js: pure as-of projection from authorized verified facts. Validity, coverage, recognition timestamp, exact amount and history gates; no inference from opportunity status.
- backend/db/verified-sales-report-repository.js: disabled, candidate-only, read-only bounded repeatable-read projection for authorized Super Admin. No HTTP route imports it. Financial role matrix remains to be approved; HR, Project Manager and ordinary Reports access are not a financial entitlement.
- backend/verified-sales-backfill-audit.js: offline dry-run reconciliation with duplicate, ambiguous, excluded and candidate dispositions. Inputs are authorized owner-provided structured records, matched CRM references and documented unit mappings. sourceRecordedAt represents historical source capture before source verification; ledger event recordedAt represents ledger append after verification.
- The active KPI API continues to set sales/targets unavailable, remove supplied financial facts, suppress evidence, and export availability rather than fake amounts. A valid candidate is NOT an approved production sale or an authorized import; the backfill utility has no write path.

## Onboarding and validation gates

1. Inspect the actual production migration ledger and verified inventory source. Agree the single canonical inventory system and reconcile external unit identifiers/aliases, including stock and existing active bookings. Do not assume identity mapping proves physical unit uniqueness.
2. Identify real written sales administration appointment and independent recorder/verifier, with least-privilege access and explicit accounting/document references. Unit name, amount or agent credit cannot be guessed.
3. Reconcile a verified export of bookings, amendments, cancellation/rebooking, both CRM opportunity references and credit at booking. Run offline reconciliation and review every ambiguous/duplicate/excluded row and candidate agreed-value total. This is not an automatic import or approval; do not upload private source documents into the KPI report.
4. Certify complete period coverage, source watermarks and independent approval. Missing/negative/incomplete coverage stays unavailable; an empty list is not proof of zero sales. Current open dates may require a clearly labeled live operational/provisional coverage contract after verified transactional integration. No silent date shortening and no false zero.
5. Review candidate SQL, reserve new migration number only after merging in-flight inventory/HR work, test staging backup and real concurrent PostgreSQL sessions, reconcile frozen stock and ledger, define rollback, approve a least-privilege writer/reader workflow. Candidate proposal is not a migration and must not be copied into the deployment runner without approval.
6. Configure separately verified quantity and value targets and immutable target approvals/working-calendar allocation in Goal 4. Generic CRM goals are not reliable sales targets. No target percentage computed without complete actuals and configured positive target.
7. Only after sign-off, wire financial adapter into the same KPI snapshot, explicitly permit financial roles and financial fields, test authorized evidence/CSV/charts and redaction, test stale snapshot, role revocation, cross-tenant/team filters, then complete full QA and controlled deployment.

## Production state

No production booking, target, unit, migration or user role was changed. No GitHub commit or VPS deployment. The KPI report financial values still display N/A. The candidate cannot be activated via a request or demo data.

## QA

Automated tests verify candidate schema on isolated PostgreSQL-compatible fixtures, domain, source coverage and as-of semantics, dry-run reconciliation, access/privacy, and current API release guards. Production concurrent database/load testing and visual UI validation remain outstanding. Final targeted QA:
- Combined report, route and permission unit regression: 119/119 passed.
- Final financial precision hardening: 25/25 KPI + ledger domain tests passed, including one new exact-cent JSON representation test, already overlapping the preceding suite for 24 cases. Distinct passed unit cases: 120.
- Existing KPI, follow-up, sales activity and security end-to-end regression: 9/9 passed.
- New candidate ledger schema PGlite integration: 1/1 passed.
- New candidate financial source repository + same proposal schema integration: 1/1 passed.
- Distinct targeted automated cases: 131 passed. These are fixture tests, not live financial or concurrent PostgreSQL production evidence.
- npm run check passed; final changed financial modules syntax checked.
- Combined source patch is based on the verified GitHub release; previous KPI checkpoint is preserved separately.
