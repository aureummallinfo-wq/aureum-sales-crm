# CRM Goal 1 Release-Candidate Review - 11 December 2026

## Decision

**Technical review: PASS. Release freeze: PENDING COMMIT SHA. Production deployment: NOT AUTHORIZED.**

The complete dirty worktree, the 11 local commits ahead of `origin/main`, backend and frontend behavior, test additions, migration scope, QA harness, and release hygiene were reviewed. Every current source change belongs to the approved CRM work: Lead/customer protection, Follow-up, Reports/Activity Report, manager coaching, Sidebar/mobile, shared theme, and their tests/documentation.

No credential file, private key, database URL value, customer export, Meta dataset, screenshot, browser profile, log, coverage artifact, or production secret is part of the changed-file set.

## Release blockers found and fixed

| Area | Fixed release risk |
| --- | --- |
| Not Interested | Manager remarks are validated before lifecycle closure, so a rejected request cannot partially close the opportunity or emit a notification. |
| Manager coaching | Create, acknowledge, and status changes are transactional; failed history or notification writes roll back the complete operation. |
| Sales Activity date scope | Work performed in-range on an older lead is counted in activity totals, hourly data, and drill-down while intake metrics remain based on lead receipt date. |
| Follow-up sorting | Due Date, Last Activity Date, Status, Assigned Agent, and Name are globally ordered on the server before pagination with whitelisted SQL. |
| Message templates | Template clicks synchronize task type, subtype, channel, legacy fields, outcome, and note text. |
| Report rendering security | Agent role/team metadata is escaped before HTML insertion. |
| Agent CSV | CSV opened from an agent drawer is scoped to that agent. |
| Coaching UI | Coaching state survives unrelated rerenders instead of depending on a post-render DOM mutation. |
| Phone privacy | Valid international calling codes such as `+92` and `+971` remain correct in the masked display. |
| Final Follow-up UI | Removed This Week/This Month, removed date/time from Recent Task, and retained the final date/filter taxonomy. |
| Role alignment | Project Manager receives team-scoped manager-remarks access consistently with backend policy; Sales Agent remains denied. |
| Browser QA isolation | The browser harness cannot inherit production database, workspace, session, webhook, or Node runtime secrets. |
| Test credentials | Dynamic E2E users use shared generated fixture credentials rather than standalone literal passwords. |

## Final verification

| Gate | Result |
| --- | --- |
| `npm run check` | Pass |
| `npm test` | 373 total, 370 passed, 0 failed, 3 environment-dependent skips |
| Browser harness | 30 passed, 0 failed; no CRM runtime failures |
| `git diff --check` | Pass |
| Risky changed filenames | None |
| Changed-file secret-value scan | No findings |

Latest browser evidence: `output/browser-qa/2026-12-11T13-50-18-866Z/`.

## Branch and production-baseline finding

The current branch is 11 commits ahead of `origin/main`. Those commits form a coherent CRM release stack and contain migration `039_hourly_agent_activity_report.sql`. The live production ledger already includes migration 039, while `origin/main` ends at migration 038. Therefore `origin/main` is behind the live database baseline and must not be used as a reset target.

The 11 local commits are not present on a remote branch. Intermediate historical commit messages contain deployment markers, but CI evaluates the pushed head commit. Do not push the stack to `main` in stages and do not temporarily end a push at an older deployment-marked commit.

## Remaining Goal 1 action

The reviewed worktree still needs to be frozen as an exact commit on a dedicated review/release branch without deployment markers. Record that candidate SHA and its rollback SHA, push the review branch for CI verification, and merge once only after the remaining production gates pass.

This session did not create a commit, tag, push, migration, backup, container restart, or production deployment.

## Next gate

Goal 2 remains blocked until a verified VPS PostgreSQL backup and restore drill exist and migrations 040, 041, and 042 pass an isolated production-like staging rehearsal in ledger order.
