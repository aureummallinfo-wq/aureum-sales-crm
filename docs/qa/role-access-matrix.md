# Aureum Sales CRM Role Access Matrix

| Route | Public | Super Admin | Sales Manager | Sales Agent | HR | Project Manager | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `/login` | Yes | Yes | Yes | Yes | Yes | Yes | Unauthenticated entry point. |
| `/dashboard` | No | Yes | Yes | Yes | Yes | Yes | Role-scoped metrics. |
| `/all-leads` | No | Yes | Yes | No | No | Yes | Sales and Project Managers are limited to their own team; only Super Admin has company-wide scope. |
| `/meta-inbox` | No | Yes | Yes | No | No | Yes | Team-scoped Meta intake workspace. |
| `/my-leads` | No | No | No | Yes | No | No | Assigned-sales-agent view; retired for leadership roles. |
| `/add-lead` | No | Yes | Yes | Yes | No | Yes | Project Manager follows the same team-scoped assignment rules as Sales Manager. |
| `/customers` | No | Yes | Yes | Yes | No | Yes | Sales Agent sees owned records; managers see their team. |
| `/follow-ups` | No | Yes | Yes | Yes | Yes | Yes | Sales Agent sees owned records; managers see their team; HR has the explicit operational workspace grant. |
| `/tasks` | No | No | No | Yes | Yes | No | Retired for leadership roles; available to Sales Agent and HR. |
| `/team-chat` | No | Yes* | Yes* | Yes* | No | Yes* | Available only when Team Communication is enabled; management views remain team-scoped. |
| `/reports` | No | Yes | Yes | No | Yes | Yes | Sales and Project Managers are team-scoped; Super Admin is company-scoped; HR receives company aggregates and agent performance without lead, customer, follow-up, or activity record details. |
| `/users` | No | Yes | Yes | No | No | Yes | Sales and Project Managers can manage only sales agents in their own team; leadership and cross-team administration remain Super Admin only. |
| `/settings` | No | Yes | No | No | No | No | Super Admin only. |
| `/access-control` | No | Yes | No | No | No | No | Super Admin only; saved screen access cannot grant administration. |
| `/my-account` | No | Yes | Yes | Yes | Yes | Yes | Own profile only. |
| `/change-password` | No | Yes | Yes | Yes | Yes | Yes | Required for temporary-password users. |
| `/access-denied` | No | Yes | Yes | Yes | Yes | Yes | Authenticated users only. |
| `/api/webhooks/leads/:id` | Token | N/A | N/A | N/A | N/A | N/A | Public endpoint protected by secret token. |

## Blocked Behaviors

- Sales Agent cannot access All Leads, Reports, Users, Settings, or settings webhooks. Sales Agents can add leads within their own assignment scope.
- Sales Manager and Project Manager cannot access Settings, Access Control, webhook configuration, or another team's records/users.
- Project Manager uses the same team-scoped operational and user-management policy as Sales Manager; it is never promoted to company-wide access.
- HR cannot access Leads, Customers, Meta Intake, Users, Settings, Access Control, or Team Chat. HR Dashboard and Reports expose aggregate metrics only; record cards and agent record tabs remain redacted or denied.
- Unauthenticated users receive `401` on protected APIs.
- Cross-agent and cross-team IDOR attempts receive `403` or scoped `404`.
- Users with `mustChangePassword=true` are blocked from workspace APIs until password change is complete.

\* Team Chat is conditional on the `AUREUM_TEAM_COMMUNICATION` feature flag. Disabling the flag removes the screen and denies its operational APIs for every role.
