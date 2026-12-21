# Checkbox and bulk action release

Live deployment: `root@200.234.46.234`, application `/var/www/nivaas`, PM2 process `nivaas`, domain `https://nivaas.space` (redirect from `https://nivass.digiinksolutions.com`).

- Leads > List: select rows or all visible leads. Changing filters clears selection.
- Bulk stage updates and follow-up completion respect lead ownership. Transfers and permanent deletion are admin-only; booked leads are protected.
- WhatsApp sends support up to 50 selected leads with an eligible connected conversation. Results show sent and failed recipients; real sends happen only after Send message confirmation.
- Compose email opens the user's email app with BCC recipients; it does not send mail from the server.
- Lead details save preferences and task/document checklists to PostgreSQL. Preferences can be used as filters. Task checkboxes record checklist completion; pipeline and visit status are managed separately.

Validation: from `server`, run `npm run test:fast` and `npm run test:integration:local`. The integration runner requires local PostgreSQL credentials with permission to create temporary test databases and removes those databases afterward. From `client`, run `npm run test:e2e` after installing dependencies and Playwright Chromium. The older `checkbox-integration.mjs` is a legacy manual harness, not a maintained npm script. Do not run it against production.

Back up source and database before deploying. Keep server/.env and uploads on the VPS. Run `node db/migrations.js` from the server directory, then restart only the `nivaas` PM2 process. Verify `/health` and compare the served JS/CSS hashes with the release build.

For Finance rollout, configure `FINANCE_DATA_KEY` and SMTP settings in the VPS `server/.env`. From `server/`, run `npm run finance:preflight -- --verify-smtp`, then `npm run finance:preflight -- --send-test=your-test-inbox@example.com`. The test email must arrive before customer EMI reminders are enabled. The preflight checks Finance tables in every ready SaaS workspace.

