# Nivaas: Next Changes Roadmap

Plan date: 21 December 2026. Baseline commit: `0d03be8`.

This roadmap was created from the initial [findings](03-Bugs-Risks-And-Verification.md). An implementation batch has since addressed B01–B08 and the requested visual redesign. The original phase descriptions below remain a reference for acceptance criteria and longer-term work.

## Current Delivery Status — 21 December 2026

| Area                      | Status                                                                                                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B01–B08                   | Implemented, with focused API/browser regression coverage                                                                                                   |
| Reference-inspired UI     | Shared Plus Jakarta Sans typography, broker-orange accents, light default, persistent black theme, consistent controls and spacing                          |
| Mobile layouts            | CRM role navigation and platform console drawer implemented; both viewport sizes covered                                                                    |
| Demo completeness         | Dashboard analytics, report aggregation, integration metadata and Meta empty state corrected; initiating-role mutation attribution fixed                    |
| Bundle work               | Real/demo separation and lazy feature pages implemented; entry size reduced from 827.51 to about 196.38 kB                                                  |
| Recovery visibility       | Finance reminder review screen and organization-scoped admin review endpoints implemented                                                                   |
| Test environment          | Client dependencies and matching Chromium installed; browser runner has an isolated Vite cache; generated build output is excluded from dev-server watches  |
| Platform metrics          | Removed fabricated revenue fallback and static charts; metrics now use API/payment/tenant records with honest empty states                                  |
| Further workflow coverage | Core journeys, role/theme smoke coverage, error recovery and a real API-backed persistence path are included; not every possible form mutation is automated |
| Product decisions         | Historical payroll snapshots, reporting policy changes, provider rollout and production capacity targets remain explicit future decisions                   |

## Visual Contract Used

The screen's job remains the existing CRM workflow for its role. Layout changes preserve the navigation hierarchy and primary actions. The visual system uses a white sidebar and pale workspace in light mode, black workspace and near-black panels in dark mode, restrained broker-orange emphasis, readable status colors, rounded controls and a consistent spacing scale. Tables scroll within their containers on narrow screens; mobile navigation uses a drawer. Loading, empty, error and retry states are part of the implementation.

Review artifacts are in [screenshots](screenshots/dashboard-light-desktop.png). The supplied Rapid-Desk reference informed typography, density and spacing; its branding and ticket-specific content were not copied.

## Recommended first batch

The first change batch should address **inventory consistency and reminder correctness**. These directly affect sales and collection operations. Combining a broad redesign or refactor with these fixes would make review and regression diagnosis harder.

| Order | Work                                   | Completion evidence                                          |
| ----- | -------------------------------------- | ------------------------------------------------------------ |
| 1     | B01: conditional inventory transitions | Invalid transitions rejected; booking/block concurrency test |
| 2     | B02: reminder outstanding amount       | Part-paid/waived/reversed examples reconcile with ledger     |
| 3     | B03: process all eligible reminders    | More than 300 items processed without starvation             |
| 4     | B04: recover abandoned reservations    | Controlled crash/retry and uncertain-send handling verified  |
| 5     | B05: expired hold recipient            | Owner gets one notification; inventory released correctly    |

For each item: write a focused regression check that demonstrates the issue, implement the smallest correction, rerun affected integration checks, then run the maintained fast suite.

## Phase 0: baseline and reproducibility

- Keep this documentation and the reviewed commit reference together.
- Restore client dependencies from `package-lock.json` with `npm ci` in a development environment, then install the matching Playwright Chromium browser.
- Rerun desktop/mobile journeys. Record results separately from the already-passing database checks.
- Reproduce B01-B05 against disposable fixtures; do not use live customer records.
- Reconcile `deploy/README.md` test command with `server/package.json`.
- Run the extended SaaS acceptance mode separately when its PostgreSQL tooling prerequisites are available.

Exit criteria: clean baseline commands documented; browser suite either passes or has actionable failures; targeted bug fixtures are reproducible.

## Phase 1: business correctness

### Inventory transition rules

Define and enforce state transitions at the database mutation boundary. Hold/extend/release, block/unblock and booking must agree about allowed source states. Keep admin actions explicit; reject stale actions rather than overwriting a more recent sale.

Files: `server/src/routes/projects.js`, booking logic in `server/src/routes/sales.js`, relevant integration tests, demo behavior where applicable.

Acceptance: available/held/blocked/booked/sold states have explicit rules; booked and sold cannot become available through unblock; concurrent commands produce one valid outcome.

### Reminder balance and delivery selection

Use ledger-compatible outstanding principal/interest after effective allocations, waivers and reversals. Define how late fees appear in reminder text. Process actionable items beyond one fixed first page.

Files: `server/src/services/jobs.js`, Finance ledger helpers as needed, reminder integration fixtures.

Acceptance: amount displayed agrees with the customer Finance view; paid items skipped; 301+ eligible accounts covered; failed attempts back off without blocking other customers.

### Reservation recovery

Define attempt lease duration, recoverable statuses, retry ceiling/backoff and operator action for uncertain sends. Use provider IDs/status reconciliation where available. A provider timeout should not automatically mean the customer received nothing.

Acceptance: restart does not strand pending reminders forever; retries do not silently duplicate known successful sends; failures are inspectable by workspace/channel.

## Phase 2: frontend reliability

- B06: expose errors/retries on Finance, bookings and other affected initial loads.
- B07: add latest-request/cancellation behavior to shared loading logic and validate resource changes.
- Add clear busy/submitting behavior around mutations that currently allow ambiguous repeated actions, after checking existing guards per screen.
- Test narrow mobile screens, modal/drawer close behavior, keyboard access and visible results for critical operations.

Exit criteria: network failures are recoverable; loading/empty/error states differ; fast record switching never shows the older record as current.

## Phase 3: fill critical journey coverage

Prioritize browser coverage by operational risk:

1. Admin creates a project/unit, records a lead and schedules a visit.
2. Sales records visit outcome, creates a booking and enters a payment.
3. Buyer sees the same booking/payment and handover checklist.
4. Admin completes or waives requirements with a reason; possession respects blockers.
5. Finance registration, attachment upload, part payment, settlement and reversal reconcile in customer view.
6. Customer creates a complaint; maintenance responds and resolves it.
7. Platform provisions a workspace; tenant signs in, renews and recovers from a failed setup.
8. Temporary-password change and password reset behavior are exercised.

Demo browser coverage is useful for UI interactions. Add a smaller real API-backed browser path for persistence and role/tenant integration confidence; demo parity alone cannot establish those guarantees.

Exit criteria: each implemented journey records role, fixtures, viewport and expected final state; screenshots/traces available on failure; provider delivery is separately verified.

## Phase 4: performance and maintainability

### Frontend

- Inspect the production dependency graph before making bundle changes.
- Select demo/real API implementation at build resolution or another approach that avoids bundling unused demo dependencies.
- Lazy-load expensive role-specific pages if measurements justify it.
- Optimize unusually large sample images and prevent demo-only media from being unnecessarily emitted.
- Measure entry size, transferred bytes and actual loading behavior before/after.

Exit criteria: smaller production entry with no route breakage, no real-mode regression and demo builds still functional. The current baseline is approximately 827.51 kB minified JS / 220.98 kB gzip.

### Backend

- Extract small domain services from `sales.js`, `core.js` and other large modules after adding characterization coverage.
- Keep transaction boundaries explicit; preserve locked booking checks.
- Profile slow lists with realistic tenant datasets before adding pagination/index changes.
- Consider a durable outbox for notifications/provider work that must follow committed business mutations.

Exit criteria: one domain at a time is simpler to review and tests preserve the same business result. File splitting alone is not a product improvement.

## Phase 5: product decisions before feature expansion

| Decision               | Why it matters                                                         | Suggested direction to discuss                                                    |
| ---------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Historical payroll     | Past exports can change when current salary changes                    | Finalized monthly snapshots and adjustment trail if payroll is an official record |
| Finance terminology    | Flat-interest and general EMI calculator can produce different numbers | Clear labels, rate type and schedule explanation                                  |
| Payment reconciliation | Property milestones and Finance ledger are separate                    | Define reporting totals and reconciliation rules before aggregating               |
| Provider readiness     | Connected credentials do not prove actual delivery                     | Workspace-level setup validation and test-delivery status                         |
| List scale             | Full lists become expensive as tenant grows                            | Agree expected lead/unit/message volumes, then measure                            |
| Staff access           | Navigation and backend module access need consistent product rules     | Role/module matrix and tests for delegated staff                                  |

These are decisions or proposals, not confirmed missing requirements. Avoid silently changing accounting, payroll or permission policies during a cosmetic task.

## Release readiness checklist

Run the relevant checks from the repository root:

```powershell
npm --prefix server run test:fast
npm --prefix server run test:integration:local
npm --prefix client run test:e2e
npm --prefix client run format:check
```

For SaaS lifecycle changes, also run:

```powershell
npm --prefix server run test:saas:acceptance
```

Then verify on a staging deployment:

- Fresh schema initialization and upgrade from representative existing data.
- Admin, sales, broker, maintenance, staff and customer access for changed workflows.
- Changed screens on desktop and a narrow phone viewport, including invalid input and failed requests.
- Persistence after refresh and cross-user visibility only where expected.
- Configured provider delivery, actual email inbox arrival and callback behavior when relevant.
- Finance/booking totals before and after correction operations.
- Backup/restore check for database and uploads; working rollback procedure.
- Health checks and post-deployment smoke checks on relevant hostnames.

Passing these checks supports the changed scope; it does not replace live operational monitoring.

## Task card template for our next changes

```text
Task:
Related finding ID:
Current behavior and fixture:
Expected behavior:
Business rule / decision needed:
Files and transaction boundary:
Migration or API contract impact:
Regression check:
Demo implementation impact:
Staging verification:
Rollback considerations:
```

## Suggested working sequence with the owner

First use this folder to agree the top-priority batch. Then implement one coherent business change per reviewable patch. Keep confirmed fixes, policy changes and UI redesign distinct so each result can be tested against a clear expected behavior.

The initial B01 inventory and B02/B03 reminder priorities have been implemented. Next work should focus on staging/provider validation, remaining deep workflow coverage and the explicit product decisions above. Larger route refactors and payroll/accounting policy changes should remain separate, reviewable tasks.

## Installable app delivery

- Both workspace and platform sidebars now include **Download app**.
- Production builds include a web app manifest, 192/512 PNG icons, maskable icon, Apple touch icon and service worker.
- Chrome/Edge use the native install prompt when the browser offers it. Dismissed or unavailable prompts leave browser menu instructions accessible.
- iPhone/iPad: open Safari, Share ? Add to Home Screen, enable Open as Web App if offered, then Add. Mac Safari: Share / File ? Add to Dock.
- HTTPS is required in deployment (localhost is supported for development verification). Serve `/manifest.webmanifest`, `/sw.js` and `/icons/` without redirecting them to login or the SPA fallback.
- CRM operations require an internet connection. The worker provides an offline reconnect screen and does not cache API responses, authenticated HTML or customer files. No offline edits or delivery queue is implied.
- Installation is browser-managed; this does not produce APK, EXE, DMG or App Store packages.
- `npm --prefix client run test:pwa` checks the production manifest, real icon dimensions, worker control, offline fallback and reconnection. Install-flow browser coverage runs with `test:e2e`.
- Removed the decorative Live Operations badge and unsupported login compliance/enterprise claims.
- Publish the updated production build to the HTTPS environment before the install option can use its native installer. Pushing source to GitHub alone does not deploy the application.
