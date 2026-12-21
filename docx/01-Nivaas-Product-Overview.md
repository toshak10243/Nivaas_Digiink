# Nivaas: Product Overview and Business Value

Analysis date: 21 December 2026. Reviewed commit: `0d03be8`.

## Implementation Update — 21 December 2026

The working tree now includes the B01–B08 fixes, a shared visual system and expanded verification. Light mode is the default; users can select a persistent black dark mode. Plus Jakarta Sans, broker-orange accents, consistent spacing, shared form/table/dialog styling and mobile navigation now apply across the CRM and platform console.

The visual direction follows the supplied [Rapid-Desk frontend reference](https://github.com/toshak10243/Rapid-Desk/tree/main/rapid_desk_frontend), while keeping Nivaas branding and workflows. Review screenshots: [light desktop](screenshots/dashboard-light-desktop.png), [black desktop](screenshots/dashboard-dark-desktop.png), [light mobile](screenshots/dashboard-light-mobile.png), [black mobile](screenshots/dashboard-dark-mobile.png).

Finance admins can now review failed or uncertain reminder deliveries. Demo reports and integrations also have complete data/empty states, and the platform dashboard uses actual records rather than hard-coded revenue and chart figures. The baseline product description below remains useful; document 03 records implementation status and verification limits.

This documentation is based on the current repository code and local verification. Production deployment, real customer data and live provider delivery were not inspected. This folder contains Markdown files; `docx` is the folder name, not the Word `.docx` file format.

## How to Read This Folder

1. [Product overview](01-Nivaas-Product-Overview.md): product, users, modules and business use.
2. [Architecture and workflows](02-Architecture-And-Workflows.md): code structure, data flow and setup.
3. [Bugs and verification](03-Bugs-Risks-And-Verification.md): evidence, severity, reproduction scenarios and test results.
4. [Next changes roadmap](04-Next-Changes-Roadmap.md): implementation order, acceptance criteria and release checklist.

## Product Purpose

Nivaas is an operational CRM for builders and real estate sales teams. It connects records from initial enquiry through property booking, payment collection, possession and complaint resolution in one system. It also includes HR/payroll, builder finance and a SaaS control plane for managing multiple builder companies.

The business benefits depend on staff maintaining daily leads, visits, bookings and payment entries in the system. Deploying the software alone will not make reports accurate; reliable source data and clear process ownership are also required.

## Users and Responsibilities

| User                   | Daily use                                                            | Business benefit                                 |
| ---------------------- | -------------------------------------------------------------------- | ------------------------------------------------ |
| Builder admin          | Projects, inventory, team, all leads, collections, reports, settings | Consolidated view of company operations          |
| Sales agent            | Assigned leads, follow-ups, visits, WhatsApp, bookings, earnings     | Next actions and customer history in one place   |
| Broker/channel partner | Own clients, property material, site visits, commission              | Referral ownership and payout visibility         |
| Office staff           | My account, leave; configured module access where supported          | Staff records and selected operational duties    |
| Maintenance            | Assigned complaints, comments, work status                           | After-sales service tracking                     |
| Customer/home owner    | Own property, progress, checklist, payments, complaints              | Booking visibility without repeated phone calls  |
| EMI customer           | Finance schedule, outstanding balance, payment receipts              | Payment history for builder finance              |
| Platform super admin   | Tenant provisioning, plans, renewals, suspension, recovery           | Operate separate builder businesses through SaaS |

Navigation is defined in `client/src/App.jsx`. Backend permissions are checked separately in the routes; a visible menu option does not itself guarantee permission.

## Modules and Current Capabilities

| Module            | Implemented capabilities                                                                                 | Purpose                                                     |
| ----------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Projects          | Project details, towers, unit types, pricing, payment plan, media, construction updates                  | Build a catalog of saleable projects                        |
| Inventory         | Unit availability, holds, block/unblock, price and cost sheet, sales kit                                 | Show available flats and current quotes to staff            |
| Leads             | Lead Number, owner, stage, source, preferences, history, import/bulk operations, priority logic          | Follow up on enquiries systematically                       |
| Visits            | Schedule, confirmation, reschedule, outcomes, reminder workflows                                         | Track the visit pipeline and next follow-up                 |
| WhatsApp and Meta | Chats, connected numbers/pages, Messenger/Instagram inbox, provider callbacks                            | Connect customer conversations to leads                     |
| AI assistance     | Gemini-backed assistance, AI twin, property-media matching and preview helpers                           | Prepare replies and sales material; provider setup required |
| Sharing           | Public project/unit links, lead association, link opens, expiry/disable controls                         | Send catalogs to customers and observe interest             |
| Bookings          | Customer linkage/login, approved offers, schedule, payments, commission/incentive records                | Record sales and collection commitments                     |
| Buyer handover    | Buyer journey, booking documents, construction updates, possession requirements/work items               | Make handover blockers visible                              |
| Finance           | Flat-interest EMI plans, registration, part/advance payments, settlement, latest-first receipt reversals | Manage collections for builder-financed properties          |
| Team and HR       | Teams, staff history, attendance, leave approvals, appraisals, payroll deductions/export                 | Manage staff operations and salary calculations             |
| Complaints        | Tickets, assignments, attachments, comments, statuses and SLA alerts                                     | Post-sale service accountability                            |
| SaaS billing      | Workspace lifecycle, subscription plans, renewal proofs and review                                       | Operate builder subscriptions                               |

Implemented means the code is present. It does not mean that every feature has completed live-provider, production and browser end-to-end validation. Current verification details are in document 03.

## Normal customer journey

```mermaid
flowchart LR
  A[Enquiry / Lead] --> B[Assignment and follow-up]
  B --> C[Property sharing and site visit]
  C --> D[Offer and booking]
  D --> E[Payment schedule and collections]
  D --> F[Optional builder Finance EMI]
  E --> G[Documents and possession checklist]
  F --> G
  G --> H[Buyer handover]
  H --> I[After-sales complaints]
```

The Lead Number connects the customer journey. Booking payments and the Finance ledger are separate records; their totals and screens should not be merged without understanding the business rules.

## Important Current Business Rules

- Demo mode uses sample data in browser memory. It does not provide durable database history across refreshes or restarts.
- Real mode uses the Express API and PostgreSQL.
- The Finance schedule uses flat interest. Its figures can differ from the general reducing-balance EMI calculator; that difference is not automatically a calculation bug.
- Finance receipts, allocations and reversal history are designed as immutable records. Corrections use the reversal workflow.
- Missing required documents and pending work block possession. Waivers and resolutions require a reason or note.
- HR payroll exports use the current salary. Historical salary snapshots and finalized payroll locking are not currently guaranteed.
- Payroll uses a calendar-day policy; unmarked days and approved paid leave are paid. Admins enter statutory deduction amounts.
- After subscription expiry, tenant API reads generally remain available while writes are blocked. Billing renewal remains accessible.
- WhatsApp, Meta, email and AI are optional external integrations. They require credentials, account setup, templates and provider availability.

## Practical Product Assessment

The codebase is a broad operational application with a database schema, migrations, transactional booking, a Finance ledger, tenant routing and automated checks. The local build and database integration checks passed.

The most useful next investment is correctness and operational reliability: inventory state transitions, reminder balances and retries, request loading errors and missing browser validation. UI polish and broader feature expansion should follow.

## Operating Model for Adoption

1. Have the admin reconcile projects, unit types, pricing and actual inventory.
2. Define each salesperson's and broker's role and lead ownership.
3. Train the team on lead sources and follow-up stages.
4. Assign responsibility for booking, payment and Finance entries.
5. Review overdue follow-ups, visits and collections daily.
6. Assign owners for handover document checklists and maintenance SLAs.
7. Complete a backup restore drill and provider-delivery checks.

Suggested business success metrics include lead response time, overdue follow-ups, visit-to-booking conversion, outstanding collections, possession blockers and complaint resolution time. These are adoption recommendations; this does not imply that a dedicated report exists for every metric.

## Evidence map

- Product/navigation: `README.md`, `client/src/App.jsx`, `client/src/pages/`.
- Business endpoints: `server/src/routes/`.
- Data entities: `server/db/schema.sql`, `server/db/master-schema.sql`.
- Finance rules: `server/src/services/finance.js`, `server/src/services/finance-ledger.js`.
- Payroll rules: `shared/payroll.js`, `server/src/routes/hr.js`.
- Coverage limitations: `QUALITY_COVERAGE.md` and document 03.
