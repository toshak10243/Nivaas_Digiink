# Nivaas Real Estate CRM

Nivaas is a real estate CRM for builders and sales teams. It connects projects, inventory, leads, site visits, bookings, buyer handover, and after-sales service in one application. AI and WhatsApp features are optional integrations that require provider credentials.

## Features

- **Projects and inventory:** Manage projects, towers, unit types, availability, pricing, cost sheets, photos, videos, and floor plans.
- **Lead management:** Track lead sources, owners, stages, follow-ups, customer preferences, and broker referrals. Supports saved views, bulk actions, and phone-match suggestions before adding a lead.
- **Site visits:** Schedule, confirm, reschedule, and record visit outcomes.
- **Sales and bookings:** Share project or unit pages, create bookings, track payment milestones, manage registry checklists, and calculate commissions or incentives. Admins can review link opens by lead, change link expiry, and disable links. New links expire after 30 days; existing links keep their previous no-expiry setting until changed.
- **Buyer and service portals:** Give customers access to booking information, project updates, and after-sales tickets with attachments. Lead, booking, payment, Finance, and handover milestones appear in one Lead Number journey; internal lead activity stays staff-only.
- **Possession checklist:** Admins track required booking documents and outstanding flat work before handover. Missing documents and open work block possession. Document waivers and work resolutions require a reason or note; buyers can view checklist progress in their portal. The Home owners tab links each property to its checklist.
- **Team and reporting:** Manage roles, assignment, payroll, commissions, and operational dashboards. Staff can request leave; admins approve or reject requests. Approved dates appear in attendance. HR payroll previews and exports current monthly salary, calendar-day deductions for absence, half days, unpaid leave and pre-join days, plus admin-entered PF, ESI, professional tax, TDS and other deductions. Approved paid leave and unmarked days are paid. Deduction changes keep a read-only revision history. Net pay is calculated from current salary at export time; historical salary is not snapshotted.
- **AI and messaging:** Optional Gemini AI assistance, WhatsApp Cloud API messaging, and LeadSathi webhook integration.
- **Tenant support:** Tenant resolution and subscription controls for multi-company deployments.

## Roles

| Role                 | Main access                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| Builder admin        | Company settings, projects, inventory, team, all leads and sales records, integrations, and reports |
| Sales agent          | Assigned leads, visits, inventory, bookings, chats, and personal earnings                           |
| Broker               | Broker-owned leads, inventory, sharing, and commission records; customer phone numbers are masked   |
| Maintenance          | After-sales tickets, assignments, comments, and ticket status                                       |
| Customer             | Own booking, payments, project updates, and service tickets                                         |
| Platform super admin | Tenant and subscription administration on SaaS deployments                                          |

## Technology

- Client: React 18 and Vite
- API: Node.js 20+, Express, and PostgreSQL
- Authentication: JWT access and refresh tokens
- Files: Local upload storage with private-file access for protected attachments

## Requirements

- Node.js 20 or newer and npm
- PostgreSQL 14 or newer
- PostgreSQL credentials with permission to create the application schema

## Run locally

The client and API run in separate terminals. The client dev server uses `http://localhost:5180` and proxies API requests to `http://localhost:4100`.

### 1. Configure the API

From the repository root, in PowerShell:

```powershell
cd server
Copy-Item .env.example .env
notepad .env
```

Set `DATABASE_URL` to your local PostgreSQL database. Set a unique `JWT_SECRET` for non-demo use. AI, email, and WhatsApp credentials can be added when those integrations are configured; they are not required for basic CRM use.

Create the schema, optionally load sample data, then start the API:

```powershell
npm ci
npm run db:init
npm run db:seed
npm run dev
```

`db:seed` loads the sample company and users. Run it only in a development database and only once. `npm run db:seed -- --reset` deletes all tenant data in the selected database before seeding; use it only when you intend to reset that database.

### 2. Start the client

In a second terminal:

```powershell
cd client
npm ci
npm run dev
```

Open `http://localhost:5180`.

### Demo without a database

For an in-memory UI demo, run this instead of the API and database setup:

```powershell
cd client
npm ci
npm run dev:demo
```

Demo mode uses sample data in the browser. Changes are not stored in PostgreSQL.

### Development sample accounts

After running `npm run db:seed`, these development-only accounts are available:

| Role        | Email                    | Password    |
| ----------- | ------------------------ | ----------- |
| Admin       | `admin@sgdevelopers.in`  | `nivaas123` |
| Sales       | `rohit@sgdevelopers.in`  | `nivaas123` |
| Broker      | `rajesh@sharmarealty.in` | `nivaas123` |
| Maintenance | `ajay@sgdevelopers.in`   | `nivaas123` |
| Customer    | `ramesh.gupta@gmail.com` | `home1234`  |

Never use sample accounts or passwords in a live environment. To set up a new company, use **First time? Set up your company** on the login page instead of loading sample data.

## Environment configuration

The complete variable list and defaults are documented in [`server/.env.example`](server/.env.example). Common settings include:

| Variable                                                                      | Purpose                                                                                                                                       |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                | PostgreSQL URL for the tenant/application database                                                                                            |
| `PORT`                                                                        | API port; defaults to `4100`                                                                                                                  |
| `PUBLIC_URL`                                                                  | Public base URL used in links and webhook setup                                                                                               |
| `BASE_DOMAIN`                                                                 | Base hostname used to build and resolve tenant subdomains                                                                                     |
| `JWT_SECRET`                                                                  | Secret used to sign authentication tokens                                                                                                     |
| `FINANCE_DATA_KEY`                                                            | Separate stable secret (32+ characters) for encrypted Finance identity and bank details; required to register finance customers in production |
| `UPLOAD_DIR`                                                                  | Upload storage directory                                                                                                                      |
| `GEMINI_API_KEY`                                                              | Optional Gemini AI integration                                                                                                                |
| `WHATSAPP_WEBHOOK_ENABLED`                                                    | Enable Meta inbound webhooks; defaults to `false`                                                                                             |
| `META_APP_SECRET` and `META_VERIFY_TOKEN`                                     | Required with strong values when WhatsApp webhooks are enabled                                                                                |
| `WA_INTRO_TEMPLATE` and `WA_TEMPLATE_LANG`                                    | Approved WhatsApp introduction template settings                                                                                              |
| `WA_EMI_REMINDER_TEMPLATE`, `WA_EMI_OVERDUE_TEMPLATE`, `WA_EMI_TEMPLATE_LANG` | Approved four-parameter WhatsApp templates for EMI reminders and overdue notices                                                              |
| `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`                            | Transactional email settings, including Finance EMI reminders; missing settings leave EMI emails failed and retryable                         |

Use strong unique secrets in deployed environments. Do not commit `.env` files or provider credentials.

## Database and tenant initialization

`npm run db:init` creates or updates the application schema. The API also applies migrations during startup.

For a multi-tenant SaaS installation, `npm run db:init:master` initializes the separate control-plane database used for tenants, subscriptions, and platform settings. On first setup, set `SUPERADMIN_INITIAL_NAME`, `SUPERADMIN_INITIAL_EMAIL`, and a unique `SUPERADMIN_INITIAL_PASSWORD` of at least 16 characters and at most 72 UTF-8 bytes. Remove the password variable after initialization. Re-running initialization also replaces the legacy `admin@nivaas.space` bootstrap account if present.

The platform portal uses `https://admin.<BASE_DOMAIN>`. Locally, open `http://localhost:5180/superadmin`. Builders sign in at their own `https://<slug>.<BASE_DOMAIN>` host.

To adopt an existing builder database, point `DATABASE_URL` at that database and register it from the `server` directory. The command uses the builder and active admin already in the database.

```sh
npm run tenant:register-existing -- <slug> <existing-admin-email> <plan> <expiry-ISO>
```

Set `SAAS_MODE=true` after registration and hostname setup. Set `SAAS_DEFAULT_TENANT` to a registered slug only if the root hostname should open that workspace. `MASTER_DATABASE_URL` can override the default `nivaas_master` database. When moving a builder to its tenant hostname, sign in again and regenerate private file links.

SaaS startup applies pending schema changes to the master catalog and each registered workspace. If an upgrade fails, startup reports the affected workspace and stops so it cannot serve traffic with an incomplete schema.

Scheduled jobs run in each active workspace database. Future runs skip suspended, expired, and deletion-scheduled workspaces. A database lock prevents concurrent runs for the same workspace across API instances.

Open **Settings → LeadSathi & WhatsApp** for workspace callback URLs. Share links and emailed property media use the configured custom domain, or the workspace subdomain. Serve these hostnames over HTTPS and preserve the original `Host` header at the reverse proxy. For a Meta app serving multiple workspaces, use the shared `/webhooks/whatsapp` or `/webhooks/meta` callback on `BASE_DOMAIN`. The shared callbacks verify the app signature and look up each connected number, Facebook Page, or Instagram account across registered workspace databases. Keep each provider asset connected to one workspace. Ambiguous events are ignored, and a failed lookup returns a retryable `503`. Existing LeadSathi URLs on the base domain resolve using the organization ID and current bridge secret.

In Super Admin, open a workspace's details to retry a failed setup. A repeated create request for the same workspace returns its existing registration. If the first successful response was lost, use **Reset Password** to issue new temporary credentials.

To remove a workspace, suspend it and schedule deletion. You can cancel during the seven-day recovery period. Finalization requires the exact workspace slug and the reference to a backup you've verified. It removes a database created and marked by the provisioner. For an existing database registered with `tenant:register-existing`, finalization removes workspace access and preserves the database. The catalog record, billing history, and uploads are retained.

Subscription payment destinations are managed in the platform admin settings. They remain hidden and payment-proof submission stays disabled until an administrator enters and explicitly verifies valid UPI and bank details. No sample bank or UPI values are used as fallbacks.

## Verification

From `server/`:

```powershell
npm test
npm run check:syntax
npm run test:fast
npm run verify:local
npm run test:saas:acceptance
npm run test:browser:local
```

- `npm test` runs unit tests without a database.
- `npm run check:syntax` parses server JavaScript and client JavaScript/JSX.
- `npm run test:fast` builds the client and runs syntax and unit checks.
- `npm run verify:local` runs the build, syntax, unit, and API integration checks with temporary databases on local PostgreSQL. The account in `server/.env` `DATABASE_URL` needs permission to create and drop test databases.
- `npm run test:saas:acceptance` provisions two builders through the Super Admin API and verifies workspace and buyer access, renewals, provider callbacks, visit reminders, and independent recovery. It uses simulated provider responses and disposable PostgreSQL databases. Install `pg_dump` and `pg_restore` or set `PG_BIN` to their directory.
- `npm run test:browser:local` builds the real client and runs the database integration suite with an additional Chromium journey that signs in, creates a lead, reloads its persisted data and checks theme persistence. Install client dependencies and Playwright Chromium first. The runner uses disposable local databases.

Browser journeys run separately from `npm run verify:local` in `server/`. From `client/`, install the Chromium test browser once and run the desktop and mobile suite:

```powershell
npm ci
npx playwright install chromium
npm run test:e2e
```

The Playwright suite starts the in-memory demo UI, signs in as builder admin, sales agent, home owner, and EMI customer, and checks their key screens and actions at desktop and phone sizes. It does not call live providers or a PostgreSQL server; the API integration suite covers server behavior. Failed browser runs save screenshots and traces under `client/test-results/`. GitHub Actions runs the browser suite on pushes and pull requests.

For CI or a separately provisioned PostgreSQL test database, set `TEST_DATABASE_URL` to a dedicated database name ending in `_test`, `_testing`, or `_integration`, then run:

```powershell
$env:TEST_DATABASE_URL = 'postgres://user:password@localhost:5432/nivaas_test'
npm run verify
```

The integration suite creates and drops a temporary schema inside that test database. It does not clear or seed the database's `public` schema.

## Production deployment

A Docker Compose deployment is provided in `docker-compose.yml`:

1. Copy `server/.env.example` to the repository root as `.env` and configure production values.
2. Set `DB_PASSWORD`, a unique `JWT_SECRET`, an HTTPS `PUBLIC_URL`, and the required Meta secrets if WhatsApp webhooks will be used.
3. Run the deployment preflight before starting services:

   ```bash
   node deploy/preflight.mjs
   ```

   It checks production secrets, HTTPS/domain settings, optional WhatsApp webhook credentials, and Docker Compose configuration without printing secret values.

4. Start the application with:

   ```bash
   docker compose up -d --build
   docker compose logs -f app
   ```

The API serves the built client when `client/dist` exists. Keep PostgreSQL and port `4100` private to the application host/network. For a new SaaS deployment, start the database and build the app image first, then initialize the master catalog and initial platform account before starting the app.

For Finance rollout, set a separate, stable `FINANCE_DATA_KEY` (32+ characters) and working `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM` in the deployment environment. Then run the Finance preflight inside the app container. It checks the Finance tables in the default database and every ready SaaS workspace without printing secrets:

```bash
docker compose exec app npm run finance:preflight -- --verify-smtp
docker compose exec app npm run finance:preflight -- --send-test=your-test-inbox@example.com
```

The second command sends one test email. Check its arrival in the inbox before relying on customer reminders. On a PM2 deployment, run the same `npm run finance:preflight` commands from `server/` after configuring `server/.env`.

Finance admins can record part payments on an EMI or an advance against the loan. Advance money fills the oldest unpaid EMI first, then upcoming EMIs; the original flat-interest schedule remains unchanged. Each receipt records the payment date, amount, late fee, mode, reference, operator, and allocation across EMIs. Admins can close a loan with a documented final payment, interest waiver, and late-fee waiver. Outstanding principal cannot be waived. Receipts, allocations, and closure records are protected from updates and deletes in the database; the customer EMI portal shows the same payment history. Deploy the database migration before using these controls.

Admins can reverse the newest effective Finance receipt with a required reason. The original receipt and its allocations remain immutable; a separate immutable reversal records the amount, date and admin. Reversed receipts stop counting toward collections and EMI balances. If the receipt closed a loan, reversal reopens it, removes that closure's waivers from the effective balance, and permits a new payment or settlement. Older receipts can be reversed after newer effective receipts are reversed. Both the admin ledger and customer EMI portal show the correction, and the buyer timeline records it.

```bash
docker compose up -d --wait db
docker compose build app
docker compose run --rm --no-deps app npm run db:init:master
docker compose up -d --wait app
```

### Tenant DNS and TLS

1. Set `SAAS_MODE=true`, `BASE_DOMAIN` to your SaaS hostname, and `PUBLIC_URL` to its HTTPS origin. In DNS, point both the base hostname and `*.<BASE_DOMAIN>` at the proxy. Publish an AAAA record only when the proxy also serves that hostname over IPv6.
2. Use an ACME client with your DNS provider’s DNS-01 plugin to issue and automatically renew a certificate for `<BASE_DOMAIN>` **and** `*.<BASE_DOMAIN>`. Configure renewal to run `nginx -t && systemctl reload nginx` after replacing the certificate. A wildcard covers `admin.<BASE_DOMAIN>` and each single-label tenant hostname. [Let’s Encrypt DNS-01 documentation](https://letsencrypt.org/docs/challenge-types/#dns-01-challenge)
3. Install [the Nginx config](deploy/nginx.conf) in the `http` context and [the proxy snippet](deploy/nginx-proxy.conf) at `/etc/nginx/snippets/nivaas-proxy.conf`. Replace the example hostname and certificate paths and remove any competing default listener on this VPS. Add IPv6 listeners for the configured ports if you published AAAA. Check `nginx -t` before reloading. Nginx forwards the original hostname so the app can resolve the workspace.
4. For a builder-owned custom domain, verify DNS ownership, point it at the proxy, and install a dedicated TLS virtual host using that exact hostname, its own certificate, and the same proxy snippet. Give it an HTTP redirect if desired. Exercise HTTPS before setting `custom_domain` in the catalog. The platform wildcard does not cover external domains.

Run the smoke check below for the base hostname, `admin.<BASE_DOMAIN>`, a tenant subdomain, and any configured custom domain. Sign in separately on the platform and tenant hosts. Super Admin sessions now expire after one hour and are revoked on logout, account deactivation, or a password or role change. Existing Super Admin JWTs require a fresh sign-in after upgrading.

### Backups and recovery

Run `bash deploy/backup.sh` daily for the supplied Docker Compose deployment. It creates a timestamped bundle containing the application database, master catalog, registered tenant databases, and uploaded files including receipts. Bundles include an inventory and SHA-256 checksums. Super Admin sessions are excluded, so recovery requires fresh sign-in. Set `BACKUP_DIR` to choose the destination and `BACKUP_RETENTION_DAYS` to change the default 14-day retention. Encrypt and keep a copy off-host with restricted access.

Online dumps capture each database separately. Set `BACKUP_QUIESCE=1` in a maintenance window to stop the app during backup for a consistent database and uploads set. The scripts target the Compose PostgreSQL cluster. Deployments with external databases need equivalent backups from their database provider.

Copy the complete bundle into `BACKUP_DIR`, build the app image, and start the target Compose database. Use the same application and master database names on the target as in the bundle.

```bash
bash deploy/restore.sh --check YYYY-MM-DD
bash deploy/restore.sh YYYY-MM-DD
```

Pass the exact bundle directory name to select a specific run. `--check` restores the archives into temporary databases, verifies catalog references, and leaves current data untouched. A confirmed restore stages all databases and uploads before switching over. It retains previous databases under the printed `nivaas_previous_*` names and previous uploads under the printed `.nivaas-previous-*` directory. Keep them until the health check, platform login, tenant login, and sample private downloads pass. A failed cutover leaves the app stopped for inspection. Legacy paired `.sql.gz` and `.tar.gz` backups predate tenant recovery. Restore their SQL and uploads into an isolated standalone environment if they are needed.

## Health endpoints

- `GET /health/live` checks whether the API process is responding.
- `GET /health/ready` checks API and PostgreSQL readiness.
- `GET /health` redirects to `/health/ready`.

After deployment, run `bash deploy/smoke-check.sh https://your-public-hostname` from a host with `curl` and Node.js installed. It checks the public TLS connection, API liveness, and database readiness without requiring login credentials.

## Repository layout

```text
client/       React application and Vite configuration
server/       Express API, database schema/migrations, and tests
shared/       Shared sample and seed data
deploy/       Reverse proxy, process manager, backup, and restore files
```

### Install Nivaas on a device

Use **Download app** in the workspace or platform sidebar. Chrome and Edge can offer a native install dialog; iPhone/iPad users get Safari Add to Home Screen instructions, and Mac Safari users get Add to Dock instructions. Availability depends on browser support. Deploy over HTTPS with the manifest, service worker and icon files from `client/dist`. The CRM requires internet; offline navigation shows a reconnect page without caching customer data. Run `npm --prefix client run test:pwa` to verify the production app installation assets and worker.
