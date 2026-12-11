# Manager Coaching Actions QA

## Result

Backend and report integration passed focused checks and the full CRM regression suite. The implementation is **not ready for release yet** because assigned agents currently have no visible screen or control to acknowledge an action; the acknowledgment endpoint works, but only direct API callers can use it.

## Coverage

- Input validation: required agent, approved metric, action length, priority, and real ISO due dates.
- Access control: anonymous requests, Sales Agent create/status denial, assigned-agent acknowledgment, and manager team scope.
- Workflow: pending → in progress → completed, manager reopen, invalid transitions, completion timestamp, event history.
- Date behavior: overdue is calculated in `Asia/Karachi`; completed actions remain completed.
- Notifications: assignment creates an in-app notification for the target agent.
- Persistence: migration-backed PostgreSQL-compatible test verifies rows, history, notification, and workspace/team isolation.
- Report UI contract: report snapshot and metric context are sent with actions; manager status controls are wired.
- Regression: complete CRM suite.

## Test evidence

| Check | Result |
| --- | ---: |
| Focused unit, API, relational, and UI-contract checks | 9 passed, 0 failed |
| Full CRM suite (`npm test`) | 336 passed, 0 failed, 3 skipped |
| Syntax checks (`npm run check`) | Passed |
| Whitespace/conflict check (`git diff --check`) | Passed |

The three skipped tests are pre-existing opt-in/browser-harness tests. No production database migration was applied and no remote deployment was performed.

## Release blocker

Add an agent-facing “My Coaching Actions” entry point that lets the assigned agent read the manager’s action and submit an acknowledgment. Then add a browser-level interaction test for the agent and rerun the focused plus complete suite.
