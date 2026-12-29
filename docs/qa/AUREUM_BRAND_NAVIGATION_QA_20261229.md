# Aureum brand & navigation — goal-based QA gate

**Date:** 2026-12-29  
**Baseline:** `aureummallinfo-wq/aureum-sales-crm`, production `main` at verified commit `c3691de1abffac413b726c8ca0917b122e99da1f`.  
**Candidate:** isolated brand-theme/navigation change set. This document is a QA checklist in the CRM repository, not a separate prototype.

**Status at candidate QA handoff:** source inspection, token contrast checks and staged targeted tests completed (42 passed, 0 failed). Browser/rendered regression, full CI, deployment and live acceptance remain pending unless separately recorded below. No result should be interpreted as proof of production deployment.

## Goal 0 — Baseline evidence and visual direction

The reported issues were confirmed against the production baseline: the active Leads status tag used near-white text on a bright gold background (approximately 1.13:1 contrast), Follow-up's neutral All temperatures chip used green, bare Agent/City selects differed from the brown task selects, and the warning panel in the new-lead row created an exceptionally tall row. Source/label badges and drawer fields used separate palettes. The old Leads theme test checked root token declarations but did not account for the higher-specificity app-shell overrides, so passing a source test alone was insufficient.

The website visual reference used for this task supplies the updated brand colors. The candidate adapts these into accessible light/dark operational surfaces, rather than reproducing a website layout or painting every control the same single accent.

| Element | Website/reference | Old CRM baseline | Candidate treatment |
|---|---|---|---|
| Navy | `#163473` | Sidebar `#0D1721` | Light navigation and primary controls use `#163473`; dark uses deep navy `#101B30`. |
| Interaction blue | `#1B63AD` | Gold `#C6A15B` light / `#C9A24D` dark for many unrelated interactions | Blue selection, focus rings and links via shared brand tokens. |
| Sky blue | `#3694CF` | Bright gold / white mismatched selected states | Dark primary accent, with an appropriate readable foreground. |
| Light background | `#F4F5F8` / white | Warm cream `#F7F1E7`, paper `#FFFDFA` | Cool light workspace `#F4F5F8`, white panel/input. |
| Dark workspace | Theme adaptation; not a claim of measured website dark-mode values | `#0B0B0B` canvas, `#101820` panel, `#201F1F` controls | `#0C1424` canvas, `#121E35` panels, `#172740` raised/input. |
| Semantic states | Not a single brand accent | Mixed green/red/amber and pale badges | Dedicated readable green, amber, red, information and neutral token pairs. |

Existing branding assets verified from the repository, not recreated:

- `frontend/assets/aureum-logo.png` — **492 × 540**, RGBA with transparent background, original multicolor mark; retain its aspect ratio and artwork.
- `frontend/assets/aureum-sidebar-background.webp` — **720 × 405**, RGB landscape architectural imagery; display it as the on-demand navigation drawer's architectural view without distortion. The image is not a new or externally sourced graphic.

The Phase 1 project specification and prior release guidance established an elegant, real-estate-focused CRM, consistent surfaces, serif display headings, sans-serif UI, and readable operational states. The website-inspired blue direction updates the previous gold-led palette; original logo and premium design details remain. Do not interpret the brand change as approval to alter business data or permissions.

- [x] Production base and screenshot-specific CSS causes inspected.
- [x] Brand references, source asset dimensions/format and candidate palette recorded.
- [ ] Confirm final brand direction visually in both modes and approve candidate screenshots.

## Goal 1 — Shared application theme and contrast

**Implementation scope**

- `frontend/aureum-brand-theme.css`: authoritative light/dark `--brand-*` tokens, legacy CSS variable adapter, shared surfaces, typography, controls, focus, selected and semantic states.
- `frontend/aureum-brand-sales.css`: dashboard, Leads/My Leads, Clients, Follow-ups/Tasks, Lead Bank, Meta Intake, Add Lead, filters, tables, drawers and warnings.
- `frontend/aureum-brand-admin.css`: Reports/KPI reports, HR, Users, Access Control, Settings, My Account and other applicable administrative surfaces.
- `frontend/aureum-brand-navigation.css`: responsive drawer/overlay navigation presentation.
- `frontend/index.html`: legacy sheets first, shared theme next, feature and navigation adapters afterwards, with cache-version updates.
- `frontend/theme-init.js` and runtime appearance handling: consistent saved light/dark/system choice and browser theme color. Dashboard chart palette maps existing series names to semantic/theme-aware colors; no series or report calculation changes.

### Verified static results

The focused brand-theme unit subset was reported **8 passed** by the core implementation agent; the integrated staged targeted test run subsequently reported **42 passed, 0 failed**. It checks required tokens, light/dark text and actionable control ratio contracts, distinguishable dashboard chart series, legacy aliases, shared blue-selected Leads/Follow-up state, accessible visually hidden labels and stylesheet order. These are declaration/source-level contracts; they are not computed-style or visual browser proof.

The sales adapter was checked for balanced rule/function delimiters, defined brand-token references and zero independent hexadecimal color literals. Its narrow `!important` replacements are limited to the existing needs-action row backgrounds/interaction states because the baseline rules themselves use `!important`. No data or statuses were deleted.

Representative calculated contrast ratios from the candidate core tokens:

| Pair | Light | Dark | Minimum for normal text |
|---|---:|---:|---:|
| Selected text / background | 5.36:1 | 8.81:1 | 4.5:1 |
| Muted text / input | 5.82:1 | 8.31:1 | 4.5:1 |
| Primary button text / fill | 11.85:1 | 5.52:1 | 4.5:1 |
| Information | 7.15:1 | 8.13:1 | 4.5:1 |
| Success | 6.80:1 | 8.48:1 | 4.5:1 |
| Warning | 6.11:1 | 7.87:1 | 4.5:1 |
| Danger | 6.02:1 | 7.66:1 | 4.5:1 |
| Neutral | 6.38:1 | 9.05:1 | 4.5:1 |

- [x] Focused shared-theme static contract suite: 8 tests reported passing.
- [x] Sales adapter static token/delimiter check and sample contrast calculations.
- [x] Integrated staged targeted theme/navigation contracts: 42 passed, 0 failed. This is not the full repository CI or a rendered-browser result.
- [ ] Confirm actual browser computed foreground/background pairs, not just source declarations; measure normal text at least 4.5:1, visible control edges/focus and relevant chart marks at least 3:1, inspect opacity/disabled and semantic mixed-color states.
- [ ] Confirm no stale legacy gold/brown/gray input, white-on-light-gold label, unreadable native select menu, or unintended white surface in dark mode; intentional brand asset and semantic accents are exceptions.
- [ ] Confirm light, dark and system preferences restore across refresh/sign-in/navigation, including live OS preference while system theme is selected. Verify normal, hover, keyboard-focus, pressed, selected, disabled, invalid and loading states.

## Goal 2 — On-demand navigation and accessibility

The final approved candidate retains a **76 px icon-only rail on desktop**, with the main workspace using the remaining width. Mobile navigation is completely hidden while the menu drawer is closed. The menu opens a labeled navigation overlay, rather than a permanently expanded sidebar; opening it does not resize or rerender the underlying workspace. Existing routes, role-based grouping, accessible labels and counts remain intact. The saved `sidebar_collapsed` appearance preference controls compact spacing inside the overlay, not expanded-rail width or automatic opening. The existing appearance-save path is reused.

Exercise these on desktop, tablet and mobile, using a test account and a populated test view:

- [ ] Fresh sign-in and route refresh: overlay closed, desktop 76 px icon-only rail visible with accessible route names, correct page heading and navigation menu trigger; on mobile the rail is fully hidden and workspace uses full width. No offscreen overlay controls are clickable or tabbable while closed.
- [ ] On desktop, test direct icon-only rail navigation, active icon, hover/focus tooltip, accessible labels and badges; correct route opens without requiring the overlay. Open by menu button on desktop/mobile, then verify real logo (contained, never stretched), architecture image (landscape ratio), title, close control, scrollable routes, count badges and accessible Sign out. On compact heights all options remain reachable without a clipped footer.
- [ ] Opening does not rerender/reset scroll, current table filters, pagination, selected status/count, user-entered form values or a draft. Main content and the desktop rail are noninteractive while the modal drawer is open and normal afterward; no background click-through/scroll.
- [ ] Close by close button, backdrop and Escape. Menu button receives focus again; body can scroll again. Open/close repeatedly with no duplicate backdrops or listeners.
- [ ] Keyboard: Enter/Space open; focus enters drawer; Tab/Shift+Tab wrap through visible enabled controls; disabled/hidden routes are skipped. Accessible label, expanded state, modal state and current-page mark reflect real state.
- [ ] Open Reports and HR accordions, where permitted; nested routes appear without navigation resetting. Selecting a child route updates the URL/page, marks the current child, closes drawer and restores focus as intended.
- [ ] Use direct links and browser Back/Forward; drawer closes and current route/expanded child stays accurate. Confirm full route labels in the expanded overlay (including compact preference) and accessible icon names on the desktop rail.
- [ ] Existing dynamic follow-up/meta/task badges retain counts, capped display where applicable, accessible labels, and update without resetting form or table state.
- [ ] Toggle compact navigation preference; save, refresh, and verify tighter overlay spacing only (76 px desktop rail, mobile hidden-rail state, closed-by-default overlay and access control unchanged).
- [ ] Log out from test account; confirm drawer closes and existing authentication/logout workflow still functions.

## Goal 3 — Required viewport and route matrix

Test both themes **and** the system preference path at representative viewport sizes. Suggested sizes are QA targets, not a new product breakpoint contract.

| Width × height | Focus |
|---|---|
| 1920 × 1080 and 1366 × 768 | Desktop 76 px icon-only rail and remaining-width registry, all header/filters, on-demand overlay, roomy report charts, short and long drawer content. |
| 1024 × 768 and 768 × 1024 | Tablet landscape/portrait; verify approved desktop/mobile rail breakpoint, responsive table/card boundaries, menu overlay, chart labels, no unwanted horizontal page scroll. |
| 390 × 844 and 320 × 568 | Mobile and narrow/short layout: no visible rail while overlay is closed, reachable menu items/sign out, touch controls, no clipped labels/drawers, natural card layout. |

For each route allowed by the test account: open page; inspect shell/header, primary and secondary actions, filters, cards/metrics, semantic badges, table/card rows, loading/empty/error states, dropdown/native option menu, modal and drawer; exercise a safe read-only interaction and verify no overflow or hidden functional content. When a view intentionally scrolls horizontally, verify the scroll affordance and access to all columns. Check 200% browser zoom and reduced-motion behavior on a representative route.

| Screen family | Candidate-specific acceptance |
|---|---|
| Dashboard | Date/agent controls, KPI cards, tooltips, chart labels/series and semantic overdue metrics; chart meaning/data remains unchanged. |
| All Leads and My Leads | Status-tag counts remain visible and selected status filters update the table; Assignment/Temperature, search, filter chips, Clear all, filter drawer groups/source/date checkboxes and selected counts all retain behavior. Warning row retains text/badge/reassignment action, is less bulky, and remains distinguishable when selected/hovered. Temperature and source/owner/actions remain present in original order; desktop status width correction and mobile card layout are checked. |
| Clients | Summary cards, status filters, active chips, date/assignment filters, table action menus, record and task drawers. |
| Follow-ups / Tasks | All/Overdue/Today/Tomorrow counts, agent/city/recent-task/next-task controls, neutral and specific temperature choices, overdue/success colors, history/task form/source attribution and existing note/evidence views. |
| Lead Bank | Search, result states, privacy/access, assignment/import previews, warnings and semantic duplicate/rejected/available indicators; no real import or claim in live QA. |
| Meta Intake | Queue filters/counts, selected rows/bulk toolbar, processing detail/disclosures, form states, metadata and status/source labels. No real approval, assignment or conversion in live QA. |
| Add Lead | Fields, selects, dropdown/tag selector, date and error states, unsaved draft retained when navigation is opened/closed. Save only synthetic data in an isolated test environment. |
| Reports and KPI | Report selectors/sections, filters, totals, tables, charts, drawers, exports and overflow. Validate displayed data/permissions remain intact; no report formula changes. |
| HR / Users / Access Control | Permitted HR child routes, user/permission tables, filters, status labels, drawer/form appearance and existing access rules. Use fixtures for any mutation. |
| My Account / Settings / Login | Password and appearance controls, login brand and field states, system theme, toast/status, account actions. No live credential or permission changes. |

## Goal 4 — Role and data safety regression

The navigation renderer must continue to honor `canAccess()`, effective configured screen access, retired routes and existing backend permissions. Role/default examples are from the baseline code; account-specific configurations can further restrict visible screens. Never broaden a role to match the visual test matrix.

| Role | Validate |
|---|---|
| Super Admin | Allowed sales/report/admin routes, Users and Access Control, Settings; no unintended HR subroute entitlement. |
| Sales Manager | Authorized management scope, team and permitted reports; no Super Admin-only routes/actions. |
| Project Manager | Existing manager-like access and account-specific configured scope; no role expansion. |
| Sales Executive (`SALES_AGENT`) | Authorized My Leads/personal workflow, Tasks and permitted Clients/Lead Bank; no All Leads management, administrative routes or unassigned records. |
| HR | Only the effective authenticated HR portal scope and other configured permissions; allowed child routes and no unauthorized sales/admin access. |

- [ ] Compare menu items, URL permissions and appropriate read-only API result/denial against the baseline account access. UI visibility does not replace backend authorization.
- [ ] Confirm no new or removed lead/customer status, source, count, distribution, filter semantics, pagination, record ownership, task result, follow-up state, reports calculation, role, endpoint or database migration.
- [ ] Preserve masked contact/privacy behavior, role-scoped counts, notification badges and sign-out flow.
- [ ] Test negative access with authorized fixture users, not by manipulating production credentials or policy. Do not submit changes, imports, deletes, appointments, approvals, bulk assignments or status edits against real sales records.
- [ ] Record console/runtime errors, failed resource/network requests and screenshot evidence using synthetic/anonymized data; avoid including personal contact information, account details or secrets in repository artifacts.

## Goal 5 — Release gate and evidence ledger

| Gate | Initial status |
|---|---|
| Source baseline and asset inspection | PASS — verified as above. |
| Shared theme focused static test | PASS reported — 8 tests; browser proof still pending. |
| Sales adapter token and contrast checks | PASS — static checks only, sample ratios recorded above. |
| Final staged targeted integration and navigation contract tests | PASS reported - 42 passed, 0 failed; full CI and rendered QA remain pending. |
| Rendered desktop/tablet/mobile + both themes | TODO — attach QA evidence and list defects/retests. |
| Role/route/accessibility regression | TODO — verify allowed and denied paths with appropriate fixtures. |
| Full repo checks and tests/CI | TODO — run actual repository check/test commands, record passed/failed/skipped and resolve regressions before release. |
| GitHub commit/PR and server rollout | TODO — release only the verified candidate, not the old dirty worktree or unrelated changes. |
| Deployed smoke + rollback readiness | TODO — confirm served stylesheet versions, deployment SHA, read-only route checks and rollback point. |

Suggested focused command from the clean repository root:

```bash
node --test src/tests/unit/ui/aureum-brand-theme.test.js src/tests/unit/ui/leads-filter-theme.test.js src/tests/unit/ui/mobile-sidebar-close-contract.test.js src/tests/unit/ui/sidebar-collapse-contract.test.js src/tests/unit/routes/report-sidebar-navigation.test.js
```

Then run the repository-defined full checks, tests and applicable E2E/browser suites in an isolated environment, and record any skips, environment limitations or defects explicitly. A successful static gate is **not** a substitute for rendered QA. Record actual commit/PR, CI and deployment evidence, server smoke and outstanding risks when available.

**Release decision:** pending final QA/CI and authorization-safe deployment verification; no initial audit claims that the candidate is already live.

