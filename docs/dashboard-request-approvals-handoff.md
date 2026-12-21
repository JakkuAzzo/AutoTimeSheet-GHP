# Dashboard request approvals

The dashboard candidate prioritizes pending calendar and task requests in the
existing updates feed and adds a separate paginated queue for portal admins,
submission managers and the specifically configured Accounts reviewers. This
queue does not grant those reviewers access to other submission categories. A
protected decision endpoint records decisions and an
immutable audit, checks the current version, prevents self-decisions, and
supports idempotent retries. Review notes survive paging and queue refresh. The
requester can view the recorded decision and note in the dashboard, but this
does not send an email. Decisions change only protected portal records.

The local test suite covers the authenticated Worker routes, requesters and
reviewers, stale versions, repeated decisions, complete details, dashboard
rendering, pagination and note preservation. `tests/request-approvals-workerd.mjs`
additionally runs the decision transaction and immutable audit against an
isolated local workerd/D1 database when `GMT_LOCAL_WRANGLER` points to an installed
Wrangler executable. Its identities are synthetic; it does not establish hosted
authorization, Outlook publication or Microsoft 365 integration.

The decision endpoint is disabled unless `REQUEST_APPROVAL_AUTHORITY=portal`
is explicitly configured. That variable is intentionally absent from the
production configuration. No Outlook publication, Microsoft List update, or
email notification is implemented by this candidate. The UI states that Outlook
publication is not connected; when the gate is closed, it shows the queue
without decision controls.

The protected API currently rejects portal decisions for these records. The
documented Microsoft 365 workflow makes the Microsoft List decision authoritative
and publishes approved calendar entries to Outlook. The GMT Web-App site was
read on 21 December 2026: a Tasks list and draft workflow lists exist, but no
list named Calendar Requests was returned. List names and the presence of rows
do not establish that the related Power Automate flows are installed or work.

Before enabling dashboard decisions or deploying this candidate:

1. Establish the actual task and calendar approval authority and the existing
   flow, preserving any draft editor. Provide a complete, protected pending
   queue that is not limited to the eight-item updates feed.
2. Connect the decision to the authoritative store and verify approved calendar
   publication and requester notification. Fail visibly if the downstream
   action is unavailable; a portal status alone must not claim synchronization.
3. Exercise approval, rejection, duplicate delivery, concurrent editing, and
   unauthorized access with synthetic identities before production use.
