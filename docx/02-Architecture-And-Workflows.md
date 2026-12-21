# Nivaas: Architecture, Data Flow and Development Guide

Analysis date: 21 December 2026. Baseline commit: `0d03be8`.

Related: [Overview](01-Nivaas-Product-Overview.md), [Findings](03-Bugs-Risks-And-Verification.md), [Roadmap](04-Next-Changes-Roadmap.md).

## Current Implementation Additions

- `client/src/design-system.css` defines the shared typography, spacing, surfaces, responsive layout and light/black theme tokens. Existing page-specific colors use theme-aware values.
- `client/src/components/ThemeToggle.jsx` owns theme state. `nivaas_theme` is persisted locally and synchronized between tabs. The early script in `client/index.html` applies the saved theme before rendering; a fresh profile defaults to light.
- `App.jsx` lazy-loads feature pages. Vite resolves `#nivaas-api` to either the real or demo implementation at build time, preventing demo records/media from entering a production build.
- `components/ui.jsx` now gives icons explicit default dimensions. `useLoad` tracks request sequence and resource identity, and `LoadBoundary` exposes failed requests with retry actions.
- `server/src/services/finance-reminders.js` owns Finance delivery selection and attempts. `jobs.js` retains scheduling and re-exports the reminder entry point.
- Reminder rows now support `reserved` and `uncertain` states plus attempt/review metadata. Both the base schema and idempotent migration cover this change.
- `GET /api/finance/reminders` lists failed/uncertain deliveries for the current organization's admin. `POST /api/finance/reminders/:id/review` records a review note and either confirms delivery or makes an eligible installment retryable. Uncertain sends require an explicit provider-history check.
- A reservation that has not started sending can be reclaimed after 15 minutes. An interrupted started send becomes uncertain and is surfaced for review; it is not blindly resent. Preparation failures retain the one-hour retry backoff.
- `client/src/api/demo-reports.js` derives report data from demo CRM records. The demo dispatches mutations before its simulated response latency, preserving the initiating role.
- `server` script `test:browser:local` builds the real client and runs a browser persistence check against the same disposable PostgreSQL/API fixtures as integration tests. The ordinary integration mode does not require Chromium.

The original architecture notes below describe the baseline. Where they describe earlier loading-hook limitations or planned bundle separation, those points are superseded by these additions and the status matrix in document 03.

## Technical structure

| Layer            | Implementation                                  | Responsibility                                                 |
| ---------------- | ----------------------------------------------- | -------------------------------------------------------------- |
| Frontend         | React 18.3.1, Vite 5.4.11                       | Role-based screens and interactions                            |
| API client       | `client/src/api/index.js`, `real.js`, `demo.js` | Choose real/demo backend and issue requests                    |
| Backend          | Node.js, Express 4, ESM modules                 | API, authorization, uploads, integrations, scheduled work      |
| Application data | PostgreSQL, `pg` driver                         | Tenant business records and transactions                       |
| Control plane    | Separate master database                        | Tenant registry, platform accounts, subscriptions and settings |
| Shared logic     | `shared/`                                       | Seed data, lead priority and payroll calculations              |
| File storage     | Local persistent upload directory               | Property media and private attachments                         |
| Deployment       | Docker Compose or PM2 with Nginx                | App process, database, TLS/proxy and backups                   |

No ORM is used; routes/services issue parameterized SQL through database helpers. A change to a business rule can affect route queries, migrations, demo API, UI and tests together.

## Request flow

```mermaid
flowchart TD
  A[React screen] --> B[api/index.js]
  B --> C[real.js / Express API]
  B --> D[demo.js / in-memory fixtures]
  C --> E[Tenant resolver]
  E --> F[Authentication and subscription rules]
  F --> G[Feature route and service]
  G --> H[Active tenant PostgreSQL pool]
  G --> I[Uploads / external providers]
```

### Frontend

`App.jsx` handles the application shell, role navigation and hash routes. `/s/:token` opens public property sharing. Platform admin is selected by the `admin.` host or local `/superadmin` entry.

`real.js` stores session tokens, sends API requests, attempts a refresh after API 401 responses and emits a session-expired event when necessary. Components consume `api.get/post/patch/...` so the demo and real implementations can share screens.

`useLoad` in `components/ui.jsx` returns `[data, reload, error]`. It now sequences requests and tracks resource identity to reject stale responses. The shared `LoadBoundary` exposes errors and retry actions even for consumers that read only data/reload.

### Backend startup and middleware

`server/src/index.js` creates request IDs, parses JSON, mounts the platform API, resolves workspaces, mounts upload/public/auth routes, applies authenticated business routes, then serves built client files.

Startup checks the upload directory and initializes schema/migrations. In SaaS mode it also applies master lifecycle updates and registered tenant upgrades. Startup stops if initialization fails. Jobs start after initialization.

### Data routing

`db.js` exposes `q`, `one`, `many`, `tx` and `masterTx`. `lib/tenant-db.js` selects the active workspace pool through `AsyncLocalStorage`. Each tenant has an isolated database; `org_id` is still used within business queries. Master database data must stay on master helpers.

`tx` checks out one connection, begins a transaction, commits on success, rolls back on error and releases the connection. When extending a transaction, use the provided `t.q/t.one/t.many` helpers so all statements stay on that connection.

## Code Map: Where to Make Changes

| Change area                 | Frontend                                                     | Backend / shared                                                         |
| --------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Navigation and role screens | `App.jsx`                                                    | Relevant route permission checks                                         |
| Projects/inventory          | `Projects.jsx`, `Inventory.jsx`, sharing components          | `routes/projects.js`, `routes/public.js`, `lib/pricing.js`               |
| Leads/visits/bookings       | `Leads.jsx`, `Visits.jsx`, `Bookings.jsx`                    | `routes/sales.js`, visit/routing/history services                        |
| Conversations and AI        | `Chats.jsx`, `MetaInbox.jsx`                                 | `routes/sales.js`, `routes/webhooks.js`, Meta/Gemini/twin services       |
| Handover                    | `Portal.jsx`, `PossessionChecklist.jsx`, `BuyerTimeline.jsx` | `routes/service.js`, possession and buyer-timeline services              |
| Finance                     | `Finance.jsx`                                                | `routes/finance.js`, `services/finance.js`, `services/finance-ledger.js` |
| HR/team                     | `Team.jsx`, `HRBusiness.jsx`, `MyLeave.jsx`                  | `routes/core.js`, `routes/hr.js`, `shared/payroll.js`                    |
| Complaints                  | `Tickets.jsx`                                                | `routes/service.js`                                                      |
| SaaS/billing                | `superadmin/SuperAdminPortal.jsx`, `RenewSubscription.jsx`   | `routes/superadmin.js`, `routes/billing.js`, tenant services             |
| Background automation       | Notifications/UI where relevant                              | `services/jobs.js`                                                       |

## Data relationships

- Organization owns teams, users, projects and leads.
- Project owns towers, unit types, units and project media/updates.
- Lead connects ownership, source, activities, documents, visits and sharing.
- Booking connects a unit, lead, customer, sales owner and optional broker.
- Booking schedule and `payments` represent property payment milestones.
- Finance loan attaches to a booking and owns EMI installments, receipts, allocations, closures and reversals.
- Possession requirements and work items track handover readiness.
- Tickets connect customer service requests with assignments, comments and attachments.
- HR attendance and leave belong to staff; payroll deductions keep revisions.
- Master tenant registry points to builder workspaces and tracks subscription lifecycle.

Important source: `server/db/schema.sql`; later upgrades also live in `migrations.js` and master lifecycle/billing migration modules. Reading base schema alone misses legacy upgrade behavior.

## Main workflows in implementation

### Booking

1. Validate unit, customer, lead ownership and optional approved discount offer.
2. Lock the unit inside a transaction and recheck availability/active hold.
3. Resolve/create customer and lead records as required.
4. Create booking and payment schedule, record initial payment when applicable.
5. Update lead and inventory state; calculate incentive/commission records.
6. Write activity and notifications around the booking workflow.

`routes/sales.js` is a key hotspot. Preserve the locked recheck when refactoring. A frontend availability check cannot replace the transaction.

### Finance

Admin selects a qualifying recorded sale and an active plan, validates customer identity fields and first due date, then creates the loan and flat-interest installments. Finance payments allocate against installments. Settlement records payment and allowed waivers. Reversals preserve the original records and undo their effective accounting impact.

The general EMI calculator and builder flat-interest schedule serve different purposes. Product labels should explain the difference before changing formulas.

### Jobs

The scheduler runs initially after approximately five seconds, then each minute. It visits eligible workspaces and acquires a per-workspace database advisory lock. Work includes AI takeover, stale-lead routing, hold expiry, SLA alerts, buyer payment alerts, Finance reminders, visit reminders and monthly reports.

The locking design avoids concurrent runs of the scheduler for one workspace, but does not by itself make every provider send crash-safe. See reminder findings in document 03.

### File handling

Public property media uses upload URLs. Protected attachments use private-file routes; direct static serving of private upload/payment-proof paths is blocked. Keep database metadata and uploaded files together in backup/recovery plans.

## Local setup

Prerequisites: Node.js 20+ and PostgreSQL 14+ per project README. This review used Node `v24.22.3` and npm `11.19.1`.

Run commands from the repository root unless a directory is specified:

```powershell
npm --prefix server ci
npm --prefix client ci
Copy-Item server/.env.example server/.env
```

Configure the local database and application settings in `server/.env`; do not paste credentials into docs. Then from `server/`:

```powershell
npm run db:init
npm run dev
```

In another terminal, from `client/`:

```powershell
npm run dev
```

Client: `http://localhost:5180`; API: `http://localhost:4100`. Vite proxies `/api`, `/auth`, `/p`, `/uploads` and `/private-files`.

Optional `npm run db:seed` from `server/` creates development sample records. Use a dedicated development database; `--reset` deletes tenant data in the selected database.

Database-free demo from `client/`:

```powershell
npm run dev:demo
```

## Configuration groups

| Group         | Key settings / requirement                                              |
| ------------- | ----------------------------------------------------------------------- |
| Core          | Database URL, API port, public URL, upload directory, auth settings     |
| SaaS          | SaaS mode, base domain, master database and optional default tenant     |
| Finance       | Stable Finance data key plus configured mail delivery for reminders     |
| WhatsApp/Meta | Connected provider assets, webhook configuration and approved templates |
| Email         | SMTP host, port, user, password, sender                                 |
| AI            | Gemini API key/model; optional for basic CRM                            |

Use `server/.env.example` for actual variable names and defaults. Provider availability and production credentials were not validated in this review.

## Deployment and maintenance

Docker Compose runs PostgreSQL 16 and the app with persistent database/upload volumes. The app's port is bound to loopback for a same-host reverse proxy. The API serves `client/dist` in production.

Relevant files: `Dockerfile`, `docker-compose.yml`, `deploy/nginx.conf`, `deploy/nginx-proxy.conf`, `deploy/preflight.mjs`, `deploy/backup.sh`, `deploy/restore.sh`.

`/health/live` checks process response. `/health/ready` checks the default database and, in SaaS mode, the master catalog. It is not a complete per-tenant/provider health report.

Existing deployment scripts describe backup inventory, database/uploads recovery and a restore-check mode. Those scripts were read as operational assets; no production backup or restore was executed here. `deploy/README.md` contains at least one stale command, recorded in document 03; prefer the current root README while reconciling it.

## Architecture improvements worth planning

- Move domain logic out of large route modules incrementally; preserve behavior with regression checks first.
- Reduce production JS entry size and isolate demo fixtures/media from real builds.
- Give async screens explicit loading, error, retry and empty states.
- Add provider delivery observability and recovery for abandoned work reservations.
- Add payroll salary snapshots/month finalization only after agreeing the business policy.
- Recheck demo/real parity whenever an API contract changes.
