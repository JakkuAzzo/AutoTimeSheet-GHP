# Dashboard time-off approvals

Accounts reviewers, submission managers and portal administrators can review
time-off requests in a paginated dashboard queue. Decisions are final in the
portal. The protected endpoint records an immutable audit, checks request
contents and version, prevents self-decisions, and supports idempotent retries.
The requester can view the recorded decision and note in the portal.

New requests created through **Request time off** carry `requestCategory` as
`time_off`. Older calendar requests without a category remain visible as
unclassified; a reviewer must explicitly confirm that one is for time off
before deciding. Explicit non-time-off calendar requests and all tasks are
excluded. Existing task records are not changed by this feature.

The portal decision does not publish an Outlook event, update a Microsoft List,
or send a requester email. The interface states that Outlook publication is
not connected. The separate task-management candidate removes the historical
task approval lifecycle; it has its own integration and release checks.

`REQUEST_APPROVAL_AUTHORITY=portal` enables decisions. The dashboard refreshes
the queue periodically when it is visible and not being edited; it preserves
unfinished notes across explicit refresh and pagination.

The local tests cover authenticated Worker routes, reviewer and requester
access, full request details, stale changes, retries, dashboard rendering and
pagination. `tests/request-approvals-workerd.mjs` uses an isolated local
workerd/D1 database when `GMT_LOCAL_WRANGLER` points to Wrangler. Its identities
are synthetic; it does not establish hosted authorization, Outlook publication
or Microsoft 365 integration. Hosted acceptance must separately verify Accounts
and admin visibility and an ordinary employee's access with controlled data.
