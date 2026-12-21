# Dashboard request approvals

The dashboard candidate prioritizes pending calendar and task requests in the
existing updates feed for portal administrators and submission managers. It
uses the existing 500-record history response and displays at most eight
updates, so it is not a complete approval queue. It does not offer decisions.

The protected API currently rejects portal decisions for these records. The
documented Microsoft 365 workflow makes the Microsoft List decision authoritative
and publishes approved calendar entries to Outlook. The GMT Web-App site was
read on 21 December 2026: a Tasks list and draft workflow lists exist, but no
list named Calendar Requests was returned. List names and the presence of rows
do not establish that the related Power Automate flows are installed or work.

Before enabling dashboard decisions:

1. Establish the actual task and calendar approval authority and the existing
   flow, preserving any draft editor. Provide a complete, protected pending
   queue that is not limited to the eight-item updates feed.
2. Implement server-enforced Accounts/admin access, stale-version conflicts,
   recorded actor and decision, and idempotent retries. Regular staff must not
   be able to decide requests through the API.
3. Connect the decision to the authoritative store and verify approved calendar
   publication and requester notification. Fail visibly if the downstream
   action is unavailable; a portal status alone must not claim synchronization.
4. Exercise approval, rejection, duplicate delivery, concurrent editing, and
   unauthorized access with synthetic identities before production use.
