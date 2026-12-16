# Verification coverage

This is a development checklist for deciding whether a feature is ready for the deployment teammate. A passing test suite is evidence for the paths it exercises; it is not a claim that all routes or user actions are bug free.

## Automated checks

Run these from the repository root:

```sh
npm --prefix client run format:check
npm --prefix server run test:fast
npm --prefix client run test:e2e
npm --prefix server run test:integration:local
```

The last command needs a local PostgreSQL `DATABASE_URL` in `server/.env`. It creates and removes dedicated test databases. GitHub Actions runs the same checks with a PostgreSQL service on pushes and pull requests.

## Workflow map

| Area                  | Current API or database evidence                                                    | Browser journey                                                   | Next gap to close                                                |
| --------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------- |
| Login and roles       | Integration tests cover authentication and cross-role access                        | Admin, sales, and customer sign in during journeys                | Password reset and forced password change                        |
| Team and HR           | Team membership/history, attendance, leave decisions, payroll, and appraisal checks | Create team and person; request and approve leave; payroll export | Broker and office staff editing, half-day attendance UI          |
| Leads and visits      | Lead Number, assignments, duplicate phone suggestions, visit and chat flow          | Sales creates and searches a lead                                 | Visit scheduling and chat UI                                     |
| Inventory and sharing | Media scope, public links, views, expiry, disabling, and permissions                | Public project link open and disable                              | Unit media upload and cost sheet UI                              |
| Bookings and handover | Booking, payment, lead timeline, and possession checklist checks                    | Buyer reads checklist and timeline                                | Booking creation, payment entry, handover completion UI          |
| Finance               | Schedule, payment ledger, settlement, reversal, privacy, reminders                  | Admin loan view and reversal; customer schedule and receipt       | Finance registration and document upload UI                      |
| Complaints            | API privacy, comments, photos, and status checks                                    | None                                                              | Customer complaint and staff resolution UI                       |
| SaaS and billing      | Two-tenant acceptance and billing unit checks                                       | None                                                              | Platform admin and tenant signup UI                              |
| Database upgrades     | HR backfill and populated legacy finance closure upgrade                            | Not applicable                                                    | Replay other historical schema versions with representative data |
| WhatsApp and email    | Mocked success and failure paths in integration tests                               | None                                                              | Live provider checks with configured credentials                 |

## Manual review before handoff

On desktop and a narrow mobile viewport, walk through each changed screen with valid and invalid input. Check that actions have visible results, refreshes preserve saved data, and a user without access cannot see restricted records. Record the date, build commit, role, and any defect found. Provider delivery and post-deployment monitoring need access to the teammate's environment.
