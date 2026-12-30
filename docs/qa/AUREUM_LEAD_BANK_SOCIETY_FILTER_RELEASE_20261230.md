# Production release authorization — Leads society filter

Date: 2026-12-30 (Asia/Karachi).

Scope: deploy the verified main revision `3f971ec12d7745b55d0e1e210bcaeb7e7f328d02`, including PR #111 (registered Lead Bank society filter options) and the previously authorized PR #110 (unified follow-up status filter).

- Main CI #398 completed successfully; PR #111 CI #397 reported 1,034 passing tests, zero failures, three skipped.
- Comparison against live revision `12c2dad36caac9d702f106f2873e184e8a044475` shows only application and test changes; no migrations or maintenance/backfill changes.
- Preflight: live readiness and database connection healthy; 44 GB disk available. Older stopped rollback preserved under the host deployment lock with durable private evidence; the normal rollback name is available for the upcoming deployment.
- Use the ordinary VPS CI/CD workflow, including its mandatory test, deployment, and health-check gates. No destructive data operations or source maintenance authorized by this release.
- Post-release: verify both canonical society choices in Leads advanced filters and ensure actual lead results remain scoped to linked, authorized CRM records.
- The user explicitly authorized GitHub and live CRM deployment.

This document triggers the standard deployment workflow and does not alter runtime code.
