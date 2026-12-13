# Aureum Sales CRM Final QA Test Plan

Date: 2026-10-09
Updated: 2026-12-11
Version: 1.1.0
Scope: Final SQA, smoke testing, functional testing, unit testing, browser QA, security testing, and client handover readiness.

## Objectives

- Verify the final role model: `super_admin`, `sales_manager`, `sales_agent`, `hr`, and `project_manager`.
- Verify that Project Manager follows the Sales Manager operational contract with strict own-team scope, including Users, while Settings and Access Control remain Super Admin only.
- Verify route protection, API authorization, object-level ownership, team scoping, webhook secret protection, temporary-password onboarding, and safe error handling.
- Verify the core CRM modules: Authentication, Dashboard, Leads, Customers, Follow-ups, Reports, Users, Settings, My Account, and Webhooks.
- Verify the Aureum UI foundation for responsive layout, typography consistency, drawers, forms, tables, filters, and browser smoke.

## Automated Gates

- `npm run check`: JavaScript syntax gate for backend, API, and frontend runtime files.
- `npm test`: Unit, functional, browser-smoke, and E2E regression tests.
- `npm run qa`: API smoke checks plus final security audit.

## Current Execution Status

- `npm run check`: Passed.
- `npm test`: Passed, 57 automated tests.
- `npm run qa`: Passed.

## Official Final QA Test Count

Unit Test Cases:
UT-001 through UT-020 = 20 tests

Functional Test Cases:
28 active tests (FT-020 and FT-021 retired with Team Chat)

Browser Smoke / Visual QA Test Cases:
19 active tests (BS-010 retired with Team Chat)

Total:
20 + 28 + 19 = 67 tests

Status:
Reconciled and verified.

## Test Case Sources

- Unit test cases: `docs/qa/unit-test-cases.md`
- Functional test cases: `docs/qa/functional-test-cases.md`
- Browser smoke / visual QA test cases: `docs/qa/browser-qa-checklist.md`
- Security QA checklist: `docs/qa/security-test-cases.md`
- Defect register: `docs/qa/defect-register.md`
- Execution evidence: `docs/qa/test-execution-report.md`

## Exit Criteria

- No known Critical or High authorization defects.
- Sales Agent cannot access restricted routes, APIs, or another agent's owned records.
- Sales Manager and Project Manager cannot access Settings, Access Control, webhook configuration, or another team's records, reports, users, or assignments.
- Project Manager can use the same team-scoped Leads, Meta Intake, Customers, Follow-ups, Reports, Users, coaching, and manager-remarks workflows as Sales Manager, but never company-wide scope.
- HR can access Dashboard, Follow-ups, Tasks, Reports, and My Account, but cannot access Leads, Customers, Meta Intake, Users, Settings, or Access Control. Dashboard and Reports must provide company aggregates without lead, customer, follow-up, or activity record details.
- My Leads and Tasks remain retired for Super Admin, Sales Manager, and Project Manager; Sales Agent owns My Leads/Tasks and HR retains Tasks.
- Super Admin can access all final administrative surfaces.
- Webhook secrets are masked after creation and validated for public inbound requests.
- Final QA documentation and handover checklist are present in `docs/qa`.
