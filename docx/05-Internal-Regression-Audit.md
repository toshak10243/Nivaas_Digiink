# Internal regression audit — 21 December 2026

## Scope

This pass started from the merged `origin/main` revision `fb1c7a5`. It covers internal code, temporary local PostgreSQL databases, the production frontend build, desktop and mobile browser journeys, and the installable app. Live production testing was excluded at the owner's request. The Solar CRM SaaS frontend was read as a visual reference; its files were not modified.

## Reproduced defects and fixes

| Defect                                     | Trigger and impact                                                                                                 | Resolution                                                                                                                           |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Refresh restores a logged-out session      | An access renewal finishes after logout and saves its old credentials again.                                       | Login/logout changes a session generation. Old requests and refresh responses cannot update or return data into a different session. |
| An old request logs out the new user       | An earlier request returns 401 after another sign-in. The old request attempts refresh and clears the new session. | Validate the request's session generation before renewal, expiry handling and returning response bodies.                             |
| Temporary refresh outage forces logout     | A 503 or transport failure is treated as expired credentials.                                                      | Preserve the current session and report a retryable error. An explicit 401/403 refresh rejection still expires the session.          |
| Dashboard labels disagree with its filters | Historical values are headed with the current month and described as homes sold this month.                        | Show the selected month/range and describe booking totals accurately.                                                                |
| Reversed dates make the dashboard unusable | From is later than To and the request fails, hiding the controls behind the page's error state.                    | Validate locally, keep the monthly data and controls available, and explain how to correct the range.                                |
| Wrong business month around midnight       | UTC month calculation still uses January after India has entered February.                                         | Initialize and reset the dashboard using the Asia/Kolkata business month.                                                            |

Additional database-backed dashboard defects:

- Sales and broker dashboards returned HTTP 500 with date filters: date placeholders collided with the user's ID and the date values were not bound. Date arguments now follow the role's identity arguments in both sales and earnings queries. Tests verify month and range requests against PostgreSQL.
- Historical sales and earnings had no upper date bound, allowing later records into historical totals. Both aggregates now respect the exclusive end of the selected period.
- The demo dashboard ignored date parameters. Bookings, payments, leaderboard and period earnings now use the selected month/range, with finance-import records excluded from sales totals.

Concurrent expired requests also reuse a completed renewal when possible. The regression suite checks a successful shared refresh, terminal expiry, and discarding a successful response from an ended session.

## Dashboard presentation

- Applied the Solar reference's compact heading, simple outlined controls, consistent 14 px panel corners, restrained shadows and tabular numeric alignment.
- Kept the existing Nivaas orange accents, default light theme, black dark theme, module actions and scoped data.
- Replaced inflated action labels with Inventory & cost sheets, Lead pipeline, Buyer handover and Bookings.
- Refreshed the desktop/mobile dashboard screenshots in `docx/screenshots`.

## Verification commands

```sh
npm --prefix server run test:fast
npm --prefix server run test:browser:local
npm --prefix server run test:saas:acceptance
npm --prefix client run test:e2e
npm --prefix client run test:pwa
npm --prefix client run format:check
```

The browser suite covers the five application roles in light/dark themes at desktop/mobile sizes, install flows, record journeys, retry behavior, session timing and dashboard filters. The real API/database journey separately verifies lead creation and persistence. SaaS acceptance covers provisioning, subscription renewal, tenant isolation, provider callback routing and database recovery.

## Recorded results

| Check                                                  | Result                       |
| ------------------------------------------------------ | ---------------------------- |
| Desktop/mobile browser suite                           | 56 passed                    |
| Server unit suite                                      | 71 passed                    |
| Real API and database/browser suite                    | 15 passed                    |
| Standard two-tenant isolation suite                    | 1 passed                     |
| Extended SaaS provisioning and recovery suite          | 6 reported test nodes passed |
| Production PWA manifest/icons/worker/offline/reconnect | Passed                       |
| Production build, demo build, syntax and formatting    | Passed                       |

## Limits of the evidence

Passing these checks verifies their exercised paths; it cannot guarantee every possible input or production condition. Provider deliveries use test fixtures. Physical iPhone/Mac/Android installation, real provider delivery, production capacity and post-deployment monitoring were not performed in this internal pass. The untracked pre-existing feature-guide PDF is outside this change.
