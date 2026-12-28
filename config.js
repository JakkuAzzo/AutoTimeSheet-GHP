const GMT_SITE_BASE_PATH = /(^|\.)gmt-services\.co\.uk$/i.test(window.location.hostname) || /(^|\.)gmt-timesheets\.pages\.dev$/i.test(window.location.hostname)
  ? ""
  : "/AutoTimeSheet-GHP";

window.GMT_APP_CONFIG = {
  // The public FormSubmit route is retained as a delivery fallback until the
  // tenant-only Power Automate intake route has a licensed owner and a
  // server-side secret store. The client always uses its JSON response path
  // and only reports success after a 2xx response.
  timesheetIntakeEndpoint: "",
  timesheetIntakeScopes: [],
  timesheetFormSubmitEndpoint: "https://formsubmit.co/7aa066a9c2d177d1c0702281ab88d0fe",
  auditFormSubmitEndpoint: "",
  jobCardFormSubmitEndpoint: "",
  taskFormSubmitEndpoint: "",
  calendarFormSubmitEndpoint: "",
  // Copies for calendar bookings and time-off requests, including updates.
  calendarFormSubmitCc: "accounts@gmt-services.co.uk",
  // Estimate email delivery is never sent directly from the browser. The
  // authenticated Worker calls the approved Power Automate flow from a secret.
  estimateHistoryEndpoint: "",
  estimateHistoryScopes: [],
  // The estimate-send HTTP trigger is tenant-authenticated. Request its
  // delegated Flow Service token only when an employee chooses Send.
  estimateSendScopes: ["https://service.flow.microsoft.com//.default"],
  // Never fall back to a personal mailbox for client delivery. New timesheets
  // are delivered to the company Accounts mailbox and copied to the legacy
  // Accounts archive while that mailbox remains in use.
  estimateAccountsBcc: "",
  // Cloudflare Worker protected portal API. Set this to the deployed Worker
  // origin in the Pages bundle; leave blank in local development.
  portalApiEndpoint: "https://gmt-portal-api.raspy-breeze-e230.workers.dev",
  // The protected Worker accepts the signed-in SPA's Entra ID token. This
  // keeps portal CRUD available without requesting the Power Automate Flow
  // Service resource, whose delegated permission may not be present yet.
  portalApiScopes: ["openid", "profile", "email"],
  portalHistoryEndpoint: "https://gmt-portal-api.raspy-breeze-e230.workers.dev",
  portalHistoryScopes: ["openid", "profile", "email"],
  // Set only after delegated Graph permissions and consent are reviewed.
  taskSharePointScopes: [],
  fallbackFormSubmitEndpoint: "https://formsubmit.co/7aa066a9c2d177d1c0702281ab88d0fe",
  legacyPersonalAccountsEmail: "acc.gmtelect@outlook.com",
  formSubmitEndpoint: "https://formsubmit.co/ajax/acc.gmtelect@outlook.com",
  formSubmitTimesheetEndpoint: "https://formsubmit.co/7aa066a9c2d177d1c0702281ab88d0fe",
  contactFormSubmitEndpoint: "https://formsubmit.co/ajax/a78f2a7fcd2b433809c0ee4f5d7a8cbe",
  // Server-enforced, tenant-only Power Automate history route.
  timesheetHistoryEndpoint: "https://default8b182d6b6f344ca284ad50ca712b54.88.environment.api.powerplatform.com:443/powerautomate/automations/direct/cu/23/workflows/491610e0763f41269a645bde6346369d/triggers/manual/paths/invoke?api-version=1",
  timesheetHistoryDetailEndpoint: "",
  // OAuth audience exposed by the Power Automate HTTP trigger. The Flow
  // Service resource URI ends in a slash, so Entra requires the double slash
  // before /.default when requesting its delegated token.
  timesheetHistoryScopes: ["https://service.flow.microsoft.com//.default"],
  timesheetHistoryAppUrl: "https://make.powerautomate.com/",
  // Drafts must be persisted by an Entra-authenticated route before they are
  // treated as shared or recoverable across devices.
  timesheetDraftEndpoint: "",
  umami: {
    enabled: true,
    scriptUrl: "https://cloud.umami.is/script.js",
    websiteId: "5eb7e2f3-2bb3-44ae-925b-47a81d9f9f65"
  },
  // Keep the legacy Accounts archive on every new timesheet delivery.
  formSubmitCc: "acc.gmtelect@outlook.com",
  allowedAdminEmails: [],
  magicLinkApiBase: "",
  entraSpaAuth: {
    enabled: true,
    tenantId: "8b182d6b-6f34-4ca2-84ad-50ca712b5488",
    clientId: "01b5a6c6-f6c1-47cb-aebe-67f07f415e4b",
    // GitHub Pages uses the project subpath; the production custom domain does not.
    // Keeping this host-aware prevents Entra from returning staff to a non-existent
    // /AutoTimeSheet-GHP/portal/ route when they use https://gmt-services.co.uk/.
    redirectPath: GMT_SITE_BASE_PATH + "/portal/",
    allowedGroupIds: []
  }
};
