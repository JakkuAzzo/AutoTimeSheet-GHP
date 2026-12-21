# GMT Timesheet Checker & Builder

Guest-first web application for GMT weekly timesheets.

Employees can submit timesheets without an account. The public form is designed for mobile and laptop use and supports day-by-day entries with:

- employee name required before submission
- week start date
- location / site per day
- optional current-location capture for punch-card records after an explicit user action
- start and finish time per day
- lunch yes/no and lunch length
- absent yes/no
- work description / notes
- image uploads per day
- plus button to add the next day
- local draft save
- calculated Basic / OT x1.5 / OT x2.0 totals
- FormSubmit email submission

Location capture is opt-in: the browser never requests geolocation automatically. A user must choose “Use current location”, review the approximate coordinates, and then submit them with the punch-card record.

## GMT overtime rules

The app uses these GMT rules:

- Monday-Friday basic hours must reach at least 40h before overtime is applied.
- If the Monday-Friday threshold is not met, weekday excess and weekend hours count as basic.
- Once the threshold is met, weekday excess is OT x1.5.
- Once the threshold is met, Saturday before 13:00 is OT x1.5.
- Once the threshold is met, Saturday after 13:00 is OT x2.0.
- Once the threshold is met, Sunday is OT x2.0 all day.
- Hours over 50 are not automatically OT x2.0.

## Configuration

Copy `config.example.js` to `config.js` for deployment and set:

```js
window.GMT_APP_CONFIG = {
  timesheetFormSubmitEndpoint: "https://formsubmit.co/YOUR_ACTIVATED_TIMESHEET_TOKEN",
  auditFormSubmitEndpoint: "",
  jobCardFormSubmitEndpoint: "",
  taskFormSubmitEndpoint: "",
  calendarFormSubmitEndpoint: "",
  fallbackFormSubmitEndpoint: "https://formsubmit.co/YOUR_APPROVED_FALLBACK_ROUTE",
  legacyPersonalAccountsEmail: "acc.gmtelect@outlook.com",
  formSubmitEndpoint: "https://formsubmit.co/ajax/YOUR_SUBMISSION_MAILBOX",
  formSubmitTimesheetEndpoint: "https://formsubmit.co/YOUR_ACTIVATED_TIMESHEET_TOKEN",
  formSubmitCc: "OPTIONAL_CC_MAILBOX",
  allowedAdminEmails: [],
  magicLinkApiBase: "",
  entraSpaAuth: {
    enabled: false,
    tenantId: "",
    clientId: "",
    redirectPath: "/AutoTimeSheet-GHP/portal/",
    allowedGroupIds: []
  }
};
```

Do not commit private tokens or secrets to a public repository.

`timesheetFormSubmitEndpoint`, `auditFormSubmitEndpoint`, `jobCardFormSubmitEndpoint`, `taskFormSubmitEndpoint`, and `calendarFormSubmitEndpoint` are category-specific routes for future business mailbox activation. Leave a category blank until its mailbox or FormSubmit token has been tested. `formSubmitTimesheetEndpoint` is retained as a backward-compatible alias for older deployments.

Current routing behavior:

- Timesheets prefer `timesheetFormSubmitEndpoint`, then `formSubmitTimesheetEndpoint`, then a `+timesheets` route derived from `formSubmitEndpoint`.
- Audit prefers `auditFormSubmitEndpoint`, then a `+audit` route derived from `formSubmitEndpoint`.
- Job Cards prefer `jobCardFormSubmitEndpoint`, then a `+jobcards` route derived from `formSubmitEndpoint`.
- Tasks prefer `taskFormSubmitEndpoint`, then the approved fallback route. New protected tasks start as `Active` without approval; email delivery is separate and unconfirmed.
- Calendar updates prefer `calendarFormSubmitEndpoint`, then the approved fallback route. Calendar requests are submitted as `Pending approval` and are published only by the Microsoft 365 approval flow.
- `fallbackFormSubmitEndpoint` is only a last-resort approved route when no configured mailbox base is available.

Submission email routing uses plus-addressed aliases derived from `formSubmitEndpoint` so Outlook or Power Automate can filter by recipient:

- To contains `+timesheets` -> Timesheets folder
- To contains `+audit` -> Audit folder
- To or CC contains `+jobcards` -> GMT Portal / Job Cards

Job card photos are attached to the same `+jobcards` email as the job card details when an image is selected.

FormSubmit may treat each plus-addressed alias as a separate destination. Confirm one test email to each alias before relying on the rules in production.

See `docs/business-mailbox-power-automate-migration-plan.md` for the Microsoft 365 business mailbox migration plan, `docs/mail-routing-verification-checklist.md` for the pre-cutover delivery, forwarding, and backup checks, `docs/outlook-onedrive-filing-and-index-plan.md` for the storage/index plan, and `docs/power-automate-build-runbook.md` for the production flow build order, validation and rollback steps. The older WordPress handover proposal is marked as superseded in `docs/bonline-wordpress-handover-plan.md`; the current public-site target is GitHub Pages and Cloudflare Pages. The marketing pages are static files at the repository root and in the generated `services/` and `process/` directories.

The staged replacement for the legacy personal Outlook intake is documented in
`docs/timesheet-fallback-routing-plan.md`. It must not be enabled until the
dedicated `info+timesheets` FormSubmit destination is activated and delivery,
attachment, SharePoint filing, filtered external-copy, and rollback tests pass.

See `docs/entra-github-pages-authentication-plan.md` for the Microsoft 365
sign-in boundary for the staff portal. The static site can use Entra sign-in to
gate its interface, but private Microsoft data still needs Power Automate or a
secure backend.

See `docs/portal-request-approval-flow.md` for the task and calendar request
approval model. The portal does not treat a browser-side action as an approval:
licensed accounts users approve records in Microsoft 365 before a calendar event
is created.

## Cloudflare protected portal

`cloudflare-worker/` contains the Entra-verified D1 history service. It exposes
owner-filtered history and record create/read/update operations for timesheets,
clock events, estimates, job cards, tasks and calendar requests. The optional
soft-delete route is restricted to drafts or approved administrator identities;
submitted versions remain in the audit table.

Build the Pages upload from a hydrated checkout with:

```bash
node tools/build-cloudflare-pages.mjs /tmp/gmt-pages-build
```

The public marketing pages are static routes under `services/` and `process/`
and are also present at the repository root for GitHub Pages. If you edit the
page definitions, run `npm run generate:marketing-pages` and then
`npm run test:marketing:contract` before building the Cloudflare Pages bundle.

Production Pages deployments run from GitHub Actions after changes reach
`main`. The workflow builds and checks the bundle, then deploys it to the
`gmt-timesheets` Cloudflare Pages project. Configure repository Actions secret
`CLOUDFLARE_API_TOKEN` with a custom token scoped to the GMT account and the
Cloudflare Pages: Edit permission. Configure the repository Actions variable
`CLOUDFLARE_ACCOUNT_ID` with the GMT Cloudflare account ID. Do not put the API
token in repository files or workflow variables. You can also start a
production deployment with the workflow's manual dispatch on `main`.

Set `GMT_WORKER_URL` when building the production bundle so the protected API
origin is written into `config.js`. Existing intake flows still own attachment
filing into SharePoint/Excel; the Worker provides the durable protected history
and cross-device edit source.

## Current structure

- `index.html` — guest employee timesheet form
- `script.js` — guest form logic, calculations, draft save, FormSubmit submission
- `styles.css` — responsive mobile/laptop styling
- `config.example.js` — safe deployment configuration template
- `audit/index.html` — browser-side archive audit/reconciliation tool
- `docs/admin-magic-link-encrypted-storage.md` — secure admin storage and magic-link backend design
- `server.js` — legacy Express/SQLite backend retained for reference during migration

## Admin records and encrypted GitHub storage

The requested admin feature requires a backend. GitHub Pages alone cannot securely:

- send one-time admin access links
- verify admin identity
- hold a GitHub write token
- write employee records into GitHub
- decrypt records only for verified admins

See `docs/admin-magic-link-encrypted-storage.md` for the backend contract and secure architecture.

## Local development

Static guest form:

```bash
npx serve .
```

Legacy backend, if needed:

```bash
npm install
npm start
```

## Browser compatibility

Requires a modern browser with:

- ES6+ JavaScript
- Fetch API
- LocalStorage
- CSS Grid/Flexbox

## License

ISC
