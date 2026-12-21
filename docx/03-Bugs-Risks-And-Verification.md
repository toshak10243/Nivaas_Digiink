# Nivaas: Bugs, Risks and Verification Evidence

Review date: 21 December 2026. Baseline: `0d03be8`.

## Implementation Status — 21 December 2026

The original findings below are retained as the baseline audit record. B01–B08 have now been implemented in the working tree; they are no longer a list of untouched defects.

| Finding | Resolution                                                                                                          | Regression evidence                                                                                               |
| ------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| B01     | Block/unblock uses conditional updates and rejects units with a live booking                                        | Invalid available/booked/sold unblock attempts return 409; valid block/unblock succeeds                           |
| B02     | All Finance reminder channels use effective outstanding principal/interest after allocations, waivers and reversals | Part-paid installment produces the remaining balance in its reminder                                              |
| B03     | Actionable delivery states are filtered before the batch limit                                                      | 301 overdue installments are processed across successive runs                                                     |
| B04     | Separate reserved/started/uncertain states, attempt ownership and admin reconciliation                              | Abandoned reservations recover; started sends become uncertain; review permissions and acknowledgment are checked |
| B05     | Hold expiry returns the former owner before clearing the hold                                                       | Former owner receives one notification across repeated job runs                                                   |
| B06     | Shared request error/retry boundary, plus Meta/platform error states                                                | Browser fails the initial booking request, retries and renders saved data                                         |
| B07     | Request sequencing and resource identity prevent stale updates                                                      | Browser resolves the newer resource before the older one and retains the newer record                             |
| B08     | Deployment instructions use maintained npm scripts                                                                  | Documented command names reconciled with package scripts                                                          |

Additional corrections found during implementation: missing demo dashboard/report routes, incomplete demo integration metadata, demo role-switch attribution during artificial latency, unbounded icon dimensions, mobile platform navigation, and hard-coded platform revenue/chart values.

The production entry is now approximately **196.38 kB minified / 62.98 kB gzip**, compared with 827.51 / 220.98 kB at baseline. Feature pages load as separate chunks, and demo sample media is absent from the production output. This is an entry-bundle measurement, not a measured whole-page loading-time claim.

### Final Verification Results

| Check                                         | Result  | Scope                                                                                                              |
| --------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------ |
| Production build                              | PASS    | Lazy feature chunks; no demo sample media in real output                                                           |
| Standalone demo build                         | PASS    | Inlined HTML build remains supported                                                                               |
| Syntax                                        | PASS    | 136 JavaScript/JSX files                                                                                           |
| Unit tests                                    | PASS    | 71 passed                                                                                                          |
| API integration plus real browser persistence | PASS    | 15 passed, including the actual built client against temporary PostgreSQL/API fixtures                             |
| Standard two-tenant integration               | PASS    | 1 passed                                                                                                           |
| Extended SaaS acceptance                      | PASS    | 6 reported test nodes, including provisioning, renewals, callbacks and independent recovery                        |
| Desktop/mobile browser suite                  | PASS    | 36 passed; role/module/theme coverage, navigation, key workflows, error recovery, request ordering and icon bounds |
| Formatting and patch whitespace               | PASS    | Pinned Prettier and `git diff --check`                                                                             |
| Live external provider delivery               | NOT RUN | Provider behavior is simulated in automated integration tests                                                      |
| Production rollout/load test                  | NOT RUN | Local validation does not establish production capacity or deployment state                                        |

The platform UI browser test uses controlled empty API responses; the separate SaaS suites verify real platform APIs and databases. The real browser persistence check is an admin lead flow, not exhaustive browser coverage of every write path.

The historical payroll policy remains a documented product decision: past reports still use current salary until a snapshot/finalization policy is specified. Live provider credentials, actual message delivery and production rollout remain environment-specific verification work.

## Scope and Evidence Definitions

The review inspected repository architecture, primary UI/API flows, schema and migrations, jobs, deployment configuration and existing coverage. Existing build, unit and database checks were run. This was not an exhaustive audit of every route, line or visual state; the list does not claim to identify every possible bug.

- **Source-confirmed:** a defect or contradiction is directly visible in the implementation; this does not claim production reproduction.
- **Risk:** failure requires a condition such as concurrency, a crash or request ordering; targeted reproduction is still pending.
- **Gap:** missing capability or coverage, or a current policy limitation; not automatically a bug.
- **P1:** data consistency, collection correctness or delivery coverage; prioritize in the next fixes.
- **P2:** reliability, usability, performance or maintenance; schedule a correction.

## Baseline Verification (Before Fixes)

| Check                                           | Result  | Evidence / limitation                                                                                                                |
| ----------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Production client build                         | PASS    | Vite build completed; entry JS `827.51 kB`, gzip `220.98 kB`; large-chunk warning                                                    |
| Syntax check                                    | PASS    | 132 JavaScript/JSX files parsed                                                                                                      |
| Unit suite                                      | PASS    | 71 passed, 0 failed, 0 skipped                                                                                                       |
| Local API integration                           | PASS    | 12 passed, 0 failed, 0 skipped; temporary PostgreSQL database                                                                        |
| Two-tenant integration                          | PASS    | 1 passed; separate hosts, sessions, records and files                                                                                |
| Desktop/mobile Playwright                       | BLOCKED | Runner could not find `client/node_modules/playwright/cli.js`                                                                        |
| Pinned Prettier formatting check                | NOT RUN | `client/node_modules/prettier/bin` is absent in the current dependency installation; new Markdown structure/links checked separately |
| Extended SaaS acceptance                        | NOT RUN | `test:saas:acceptance` is a distinct mode; ordinary two-tenant integration is not equivalent                                         |
| Live WhatsApp/SMTP/Gemini/Meta delivery         | NOT RUN | Integration tests use simulated providers                                                                                            |
| Production deployment, restore and load testing | NOT RUN | Outside this local analysis                                                                                                          |

Commands used: `npm run test:fast` and `npm run test:integration:local` from `server/`; `npm run test:e2e` from `client/`.

The initial Vite build/browser attempts hit a sandbox directory-access error. The fast suite passed when rerun outside the sandbox. The browser rerun reached the missing Playwright dependency error above. These environment failures are not recorded as product UI regressions.

The local integration runner was inspected before execution: it only accepts local PostgreSQL hosts, creates temporary databases and removes them afterward. It was not run against a production database.

## Findings summary

| ID  | Priority        | Classification                     | Finding                                                                    |
| --- | --------------- | ---------------------------------- | -------------------------------------------------------------------------- |
| B01 | P1              | Source-confirmed                   | `unblock` can set a booked/sold unit back to available                     |
| B02 | P1              | Source-confirmed                   | EMI reminders use original installment amount after part payment           |
| B03 | P1              | Source-confirmed, volume-dependent | First 300 overdue installments can starve later reminders                  |
| B04 | P1              | Risk, crash-dependent              | Finance reminder rows stuck in `sending` have no visible reclaim path      |
| B05 | P2              | Source-confirmed                   | Expired hold owner notification is skipped                                 |
| B06 | P2              | Source-confirmed                   | Several API failures leave screens on indefinite loading                   |
| B07 | P2              | Risk, ordering-dependent           | Shared loading hook can apply an older response after a newer one          |
| B08 | P2              | Source-confirmed                   | Deployment README references a missing npm script                          |
| G01 | P2              | Measured performance gap           | Large initial JS bundle and demo assets emitted in real build              |
| G02 | P2              | Environment/coverage gap           | Browser checks unavailable in current dependency installation              |
| G03 | Policy decision | Known product limitation           | Historical payroll uses current salary rather than a frozen monthly record |

## B01: Inventory unblock breaks unit state consistency

Evidence: `server/src/routes/projects.js:824` handles block/unblock together. It validates the current state only for `action === 'block'`. The following update sets `available` for `unblock` with only `WHERE id = $1`.

Scenario to reproduce in a disposable database: create a booked unit, then exercise the admin inventory action `unblock` for that unit. Expected: reject because the unit is not blocked. Current source path: updates status to available while the booking remains. The normal UI may hide the action, but the backend rule must also enforce the transition.

There is also a concurrency risk for blocking: its pre-read state is checked before an unconditional update. A booking completed between the read and update could be overwritten. This race was not reproduced locally.

Fix: make block/unblock updates conditional on allowed current states in the update itself, check affected rows and return 409 on conflict. Keep booking and inventory invariants consistent.

Acceptance: available-to-blocked and blocked-to-available work; booked/sold-to-unblock fails; simultaneous booking/block cannot leave booking and unit statuses inconsistent.

## B02: EMI reminder amount ignores effective part payment

Evidence: `server/src/services/jobs.js:75` selects `fi.amount_due`. Lines 91 onward calculate effective remaining balance only in the eligibility condition. Notification/email/template values at lines 107, 114, 139 and 217 use the original amount.

Example: EMI amount is INR 10,000 and effective principal/interest allocation has already paid INR 4,000. The installment remains eligible, but the outgoing reminder still uses INR 10,000 instead of the INR 6,000 schedule balance. Late fees must be represented separately according to the agreed rule.

Fix: select a named outstanding amount using the same effective allocation/waiver rules as the ledger and use it consistently across channels. Take receipt reversals into account.

Acceptance: unpaid, partly paid, waived, reversed and settled cases show correct outstanding amounts; fully settled installments are skipped.

## B03: Reminder selection can permanently miss installments after the first 300

Evidence: `server/src/services/jobs.js:94` orders eligible installments by due date/ID and applies `LIMIT 300`. Completed delivery records are checked later, inside the loop, rather than excluded before that limit. Old unpaid installments remain in the first page after sending.

Scenario: 301 eligible installments, with the first 300 remaining unpaid after their reminders have been sent. Subsequent runs keep selecting those same 300. Item 301 is never reached until some earlier items cease to qualify. Upcoming reminders can be crowded out as well.

Fix: select actionable deliveries per channel before limiting, or use bounded keyset paging across the complete eligible set. Preserve deduplication and failure backoff.

Acceptance: seed at least 301 overdue items plus upcoming items; repeated runs eventually process every actionable delivery without duplicate confirmed sends.

## B04: Crash recovery for Finance reminder reservations

Evidence: `server/src/services/jobs.js:120` and `:173` reserve deliveries with status `sending`. Conflict updates permit retry only when status is `failed` and the retry delay elapsed. No Finance reminder recovery for abandoned `sending` rows was found in the reviewed flow.

Risk scenario: reserve row, then terminate the process before status is finalized. Restart keeps the row in `sending`; subsequent inserts conflict and cannot reclaim it. A crash after provider acceptance introduces a separate duplicate-send ambiguity.

Fix: introduce a bounded reservation lease/reconciliation strategy with attempt metadata and provider identifiers. Do not blindly resend an uncertain successful delivery. Surface unresolved rows for operator review.

Acceptance: crash before provider send becomes retryable; crash after provider acceptance reconciles or is visibly marked uncertain; concurrent job workers cannot both own the same attempt.

## B05: Expired hold notification has lost its recipient

Evidence: `server/src/services/jobs.js:33` clears `hold_by` in the update and returns `hold_by`. The following `if (u.hold_by)` is therefore false because the returned value is the updated null.

Impact: unit availability is restored, but its former hold owner does not receive the intended expiry notification.

Fix: preserve the previous owner before clearing the hold, return it from an atomic update flow, then notify that user.

Acceptance: one expired owned hold becomes available and creates the owner notification; an unexpired hold stays unchanged; rerun does not duplicate the expiry notification.

## B06: API failure is displayed as endless loading

Evidence: `client/src/components/ui.jsx:506` exposes an error value. `pages/Finance.jsx:22` and `pages/Bookings.jsx:10` destructure only data/reload, then render `Loading` while data is null. A rejected initial request leaves data null and the error unused. Similar patterns exist in detail views.

Scenario: return 500/403 or fail the network for an initial Finance/bookings request. Expected: useful error and retry. Current source behavior: indefinite loading until a later successful reload/remount.

Fix: represent initial loading, loaded empty, error and refreshing states explicitly. Decide whether old data remains visible during refresh.

Acceptance: initial error gives retry; empty response gives empty state; successful retry renders content; refresh error is visible without silently presenting stale data as current.

## B07: Shared loading hook allows out-of-order results

Evidence: `components/ui.jsx:506` uses one mutable `alive` flag for all loads. Dependency cleanup sets it false and the next effect sets it true. There is no request sequence check or cancellation. Lead detail uses this hook with `[id]` in `pages/Leads.jsx:596`.

Risk scenario: request A starts, selection changes and request B starts, B resolves first, A resolves last. Because the shared flag is true again, A can overwrite B's state. Exact user-visible reproduction depends on component reuse and request timing.

Fix: add latest-request sequencing or abort support, plus the desired data-reset behavior on identity changes. Apply only results belonging to the active resource.

Acceptance: delay A longer than B; after selecting B, the displayed record stays B. Unmount and repeated refreshes do not produce stale state updates.

## B08: Deployment instructions contain a dead test command

Evidence: `deploy/README.md:11` instructs `npm run test:checkboxes`; `server/package.json` does not define that script.

Fix: reconcile the deployment guide with maintained verification commands and clarify whether `checkbox-integration.mjs` remains supported. Do not add an alias without reviewing what that older script changes.

Acceptance: every documented npm command exists and guide prerequisites match the current test runner.

## Gaps and limitations that should not be mislabeled as bugs

### G01: Production bundle and demo dependency coupling

Build emitted an `827.51 kB` JS entry and included sample media assets, including roughly `2.33 MB` and `2.54 MB` sample images. `api/index.js` statically imports demo and real APIs; `api/demo.js` imports shared seed data and demo media.

Asset emission alone does not prove every asset downloads on every page. The measured large entry and static import graph justify bundle analysis, conditional module selection and lazy loading. Avoid claiming an actual page-load timing without browser/network measurement.

### G02: Coverage and environment

`client/e2e/journeys.spec.js` defines nine journeys for desktop and mobile projects. They cover admin/customer Finance views, team creation, leave approval, sharing, payroll export, lead creation and buyer checklist/timeline. This review could not execute them because the local Playwright CLI is missing.

`QUALITY_COVERAGE.md` also lists pending browser paths: password flows, visits/chat actions, media/cost sheet, booking/payment/handover, Finance registration/upload, complaints and SaaS UI. A green API suite does not close those UI gaps.

### G03: Payroll historical stability

`routes/hr.js` selects `profile.salary` as `current_monthly_salary`, including for past payroll months; `shared/payroll.js` calculates from that value. README already discloses this behavior.

Decision required: should payroll remain a current estimate or become a finalized historical ledger? If finalized, introduce salary snapshots, month closing, adjustment records and access rules. Negative net pay is currently flagged for review; do not change it silently without policy approval.

### Further review candidates

- Add per-workspace/job visibility; readiness currently is not a full tenant health sweep.
- Characterize large list queries and indexes with realistic volumes before choosing pagination and indexes.
- Review post-commit side effects: several business mutations write notifications/history after their main transaction, so side-effect failure semantics deserve explicit tests.
- General EMI calculator versus flat-interest Finance labels need product clarity, not an automatic formula rewrite.

## What passing tests establish

The checked implementation has meaningful automated coverage for calculations, validation, role and tenant behavior, booking/payment flows, HR, Finance ledger/reversals, sharing and simulated provider interactions. It is a useful baseline for controlled changes. The source findings above explain why passing existing tests is not equivalent to every business rule being covered.
