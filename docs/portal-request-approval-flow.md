# Portal Request Approval Flow

> Current decision, 21 December 2026: time-off decisions made by Accounts
> reviewers or portal administrators are final in the portal. Outlook
> publication and requester email are not connected. Tasks do not require
> approval; the separate task-management release will reconcile the legacy
> lifecycle. The Microsoft 365 approval flow described below is a historical
> proposal and must not be treated as the current decision authority.

New requests from **Request time off** carry `requestCategory=time_off`. Older
calendar requests without a category require explicit reviewer confirmation
that they are for time off. Explicit other calendar events and all tasks are
excluded from the time-off approval queue. Decisions are audited and visible
to the requester in the portal; the email to Accounts remains a separate,
unconfirmed delivery attempt.

## Purpose

The GMT GitHub Pages portal lets every authenticated staff account submit task
and calendar requests. It does not grant unlicensed users direct access to
Microsoft Lists or Outlook calendars.

`Amanda.BB@gmt-services.co.uk` owns the `GMT Operational Calendar` and is the
recommended Power Automate Outlook connection owner.

## Staff Request Path

1. A staff member signs in to the portal through Entra.
2. The portal pre-fills their display name and submits a structured FormSubmit
   email with `gmt_schema_version=1`, `gmt_type`, `gmt_record_id`,
   `gmt_status=Pending approval`, `gmt_requester_upn`, derived year/month and
   requester metadata.
3. Power Automate creates or updates a company-owned Microsoft List record.
4. A licensed accounts/admin user approves or rejects the request in Microsoft
   365.
5. For approved calendar requests, Power Automate creates the Outlook event in
   `GMT Operational Calendar`; it records the Outlook event ID on the List row.
6. The requester receives the resulting status notification.

## Permission Model

| Role | Portal | Submit request | Approve request | Direct List / calendar write |
| --- | --- | --- | --- | --- |
| Unlicensed employee | Entra-gated portal | Yes | No | No |
| Licensed accounts/admin | Entra-gated portal and Microsoft 365 | Yes | Yes | Yes, through controlled flow |
| Amanda | Calendar owner / flow owner | Yes | Yes | Flow connection owner |

## Current Technical Boundary

- When the protected service is available, the portal writes task and calendar
  requests to protected history with `Pending approval`, then attempts the
  structured FormSubmit submission. A hidden form submission is not proof that
  email was delivered or processed.
- Calendar requests and updates include `accounts@gmt-services.co.uk` as a copy,
  alongside the existing legacy Accounts copy.
  Provider acceptance and delivery to each mailbox require separate verification.
- The client-side portal does not approve requests or move task statuses.
  Accounts performs those actions in Microsoft Lists, Power Apps or an approved
  Microsoft 365 flow.
- The protected Worker rejects portal attempts to set decision statuses and
  allows edits or cancellation only while a request is pending. A requester
  may cancel their own pending calendar request.
- The dashboard calendar preview reads the published event feed only. It does
  not merge browser-local requests or protected request history into shared
  events, and it exposes retry when the published feed cannot be loaded.
- The authoritative status is the Microsoft List row created by the flow.
- Timesheet absence events are separate: the Timesheet Intake flow may publish
  those directly to the shared calendar after a valid timesheet submission.

## Release Checklist

- Create `Tasks` and `Calendar Requests` Lists with the fields in
  `power-automate-build-runbook.md`.
- Configure task and calendar FormSubmit destinations, or temporarily use the
  approved fallback endpoint and Outlook subject rules.
- Build the two approval flows under Amanda's connection and add a second
  licensed accounts co-owner.
- Submit one request as an unlicensed employee and one as a licensed employee.
- Approve one request, reject one request, and verify that only the approved
  calendar request appears in `GMT Operational Calendar`.
