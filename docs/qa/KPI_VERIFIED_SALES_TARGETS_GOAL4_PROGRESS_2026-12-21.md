# Goal 4 - Verified sales targets and achievement candidate (21 December 2026, PKT)

## Source audit and decisions

The existing generic CRM Goals capability permits editable progress/current_value and is not a finance-grade sales target source. The sales transaction ledger from Goal 3 is also a non-activated candidate; actual inventory mapping, reconciliation and production coverage remain outstanding.

A separate target administration and reporting contract is implemented locally. An assigned monthly or approved custom-period target consists of a distinct eligible sales agent, stable credited team, nonnegative whole-unit quantity target, exact nonnegative agreed PKR value target, and one immutable approved work calendar version. Actual sales count/value come exclusively from the separately verified Goal 3 ledger, never a manually edited target progress field or lead budget. No production targets have been invented or seeded.

## Calculation rules

- Date filters use inclusive Pakistan local date selection converted to half-open intervals. An approved target is allocated over its explicit approved working-date list. Friday closures, public holidays and unusual business days must be recorded in that calendar; no guessed weekday defaults, no private HR data. A current selected local workday counts as elapsed, future days do not.
- Prorated quantity or value = full approved target x selected eligible working days / approved working days in the full target period. Exact rational arithmetic is maintained until display. A partial period can have a fractional prorated quantity target (the number of actual verified unit sales stays whole).
- Quantity % = matched verified actual unit count / prorated quantity target x 100. Value % = matched verified agreed PKR actuals / prorated value target x 100. Both percentages are uncapped.
- Group percentages use summed matched actuals / summed targets, not mean of per-agent percentages. Unassigned and untargeted actuals do not inflate target ratios. Missing/incomplete per-agent target coverage cannot become an apparently complete group result.
- Explicit approved zero target is different from a missing target. A zero denominator has no applicable percentage. Overall Achieved requires both positive configured prorated targets and both actual metrics reaching threshold; unknown/zero/missing denominator or uncertified actuals are not an automatic success.
- Historical performance uses the latest approved/recorded version visible at the selected report cutoff (the earlier of server snapshot and the end of the selected PKT period). Later approvals or amendments cannot silently rewrite closed-period performance. The original version and independent approvers remain immutable. A calendar change requires reviewed versioned cancellation/replacement, not editing the denominator of an existing target.

## Candidate implementation

- db/proposals/verified-sales-targets.sql: review-only relational proposal outside db/migrations. Target-specific recorder/verifier grants (distinct from sales booking grants); tenant-safe authority and identity, versioned approved working calendars, append-only target approve/amend/void events, exact nonnegative quantity/PKR values, idempotency and locked per-agent overlap prevention. No application/public authority grants.
- backend/verified-sales-target-domain.js: pure target projection and exact allocation/achievement calculation. It is separate from the active KPI API. The KPI domain's existing target calculation is hardened consistently.
- backend/db/verified-sales-target-report-repository.js: candidate disabled read-only, bounded repeatable-read scoped adapter. This is not ordinary Reports permission; until dedicated policy is approved, only separately enabled authorized Super Admin candidate access is supported. Not imported from active routes.
- backend/verified-sales-target-configuration.js: candidate internal batch/CSV plan validation and independent recorder/verifier review, with current reference snapshot/version, stale/tampered draft detection and no editable actual/progress fields. A review-ready draft is NOT a database write, persisted approval, or financial entitlement. Future application integration must independently authenticate submission and review, derive entitlements/roster from DB, persist the server-owned draft and execute audited transactional commands only after authorization.
- docs/qa/KPI_SALES_TARGET_IMPORT_TEMPLATE.csv: header-only CSV template. No real target values. The import supports new approved-period target plans only; amendments/voids require separate reviewed commands.
- The existing KPI API financial guard and target N/A state remain active. No target administration screen or write endpoint is exposed in the live report.

## Release gates and limitations

1. Approve the actual target policy and authorized target recorder/verifier role assignments. Target beneficiary cannot record or verify their own target. Resolve active eligible sales staff and credited teams.
2. Approve complete project-specific working calendars and actual monthly quantity/PKR target plans. Reconcile existing target records if any; never substitute generic goal progress or unverified manual numbers.
3. Validate Goal 3 canonical unit mapping and verified sales ledger coverage. Current open dates may need explicit live operational coverage after verified sales workflow integration.
4. Review proposal against the actual current production migration ledger and in-flight HR/inventory work. Reserve migration versions, test on isolated staging backup, verify real concurrent PostgreSQL operations and least-privilege app roles. Candidate SQL is not a deployed or automatic migration.
5. Add actual target administration persistence and independently authenticated approvals only after deliberate activation review. Integrate verified target and sales data into the same KPI snapshot, approved financial scope, evidence/CSV and charts; complete visual browser and full-system release QA.
6. No GitHub push, deployment, data backfill, new production targets, or schema change in this turn.

## QA checkpoint

Candidate schema, target projection/achievement and candidate report adapter are tested with isolated fixtures; configuration review/CSV validation and active production release guards are tested separately. Final targeted verification:
- 144/144 report, route and permission unit tests passed, including 15 new verified target domain tests, 7 configuration/CSV tests and 2 new release gate checks.
- 12/12 existing KPI/Follow-up/Activity/security and Goal 3/4 proposal end-to-end tests passed, including the candidate target schema.
- 1/1 final candidate target repository integration test passed (separate from the 12). The historical cutoff and fingerprint remain stable after a later amendment; no private approval references escape.
- Distinct targeted test cases: 157 passed, 0 failed. The local compiler/syntax checks and patch forward/reverse checks passed. Fixture tests do not represent actual production target data or production concurrency validation.
- Previous checkpoints retained. Combined code patch remains based on 19a6c8256e0b9e0d5c58354b643e68e8a85d9c82.
