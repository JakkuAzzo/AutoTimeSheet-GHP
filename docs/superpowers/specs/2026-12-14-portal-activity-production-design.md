# Portal activity production design

## Intent and scope

GMT administrators need a chronological, attributable account of meaningful portal actions: a user starts a portal session, submits or changes a timesheet, adds a reconciliation entry against an invoice, and refreshes the shared Xero records. Portal-originated Xero invoice changes should also appear. Each entry states the actor, action, reference where available, and event time in UK local time. A browser-reported session can be missed or manufactured by an authenticated token holder; it is not independent evidence of a Microsoft sign-in. The current candidate `bb6d005` is a prototype, not complete production evidence.

The portal cannot observe everything done directly in Xero, Microsoft 365 or another application. The feed must not claim that it does. It must not equate a portal timesheet save with delivery to Microsoft 365 or equate an imported Xero snapshot with a change in Xero. Events before deployment are not reconstructed unless source records provide verifiable provenance and a separate backfill is approved.

## Approaches

1. **Best-effort feed:** keep the prototype's independent writes. Simple and minimally disruptive, but actions can succeed without an entry and a client can manufacture session events. This fails the intended reliability standard.
2. **Transactional local events plus provider reconciliation (recommended):** write D1-owned mutations and activity together in the same D1 batch; retain durable state around external operations and reconcile only from provider evidence. A verified portal-session event is described accurately; independent Microsoft sign-in auditing remains a separate provider integration. This gives a precise boundary without asserting unobservable outcomes.
3. **Central provider audit ingestion:** ingest Entra, Xero and Microsoft 365 audit events as well as portal actions. Broader, but requires separate permissions, configuration, coverage checks and potentially costs; it does not replace portal-side recording. Keep it as a separately approved extension.

## Requirements and design decisions

- Default viewer: full portal administrator only, enforced on the Worker for every request. Do not broaden to Accounts, HR, other staff or public users without explicit approval.
- Actor: use the validated token's stable tenant/object identity, account address and display name, never a client-supplied identity. Record an explicit subject when an administrator acts for an employee; do not attribute the action to the subject.
- Session: describe evidence as a portal session started after a successfully verified portal authentication, with server time and stable session identifier. An authenticated browser can request its own session event: the endpoint alone cannot prove a fresh Microsoft sign-in. Avoid claiming complete Entra sign-in coverage; separately scope any provider audit integration.
- Timesheets: log first successful portal submission and material later changes, excluding drafts, test-mode data, unchanged retries and failures. The log must say saved/submitted to the portal, not filed or received downstream. Verified provider delivery receipts are a separately scoped future event; this release must not claim or emit them.
- Reconciliation: record successful additions, edits and removals, including changes through the separate follow-up form, once, with invoice number from verified server-side data or explicitly identified invoice ID as fallback. Never include the note body, attachments, financial amounts or customer details. Preserve idempotency and optimistic concurrency.
- Xero snapshot: record only after the shared pointer and snapshot are successfully published. Xero invoice actions require successful provider response and accurate action-specific wording. For ambiguous external outcomes, retain an operation as unconfirmed; never replay a financial or email action automatically. Reconcile from provider evidence without claiming a result until verified.
- Local transactional boundary: a D1 batch must atomically commit a mutation and its activity/outbox entry, including associated record versions and concurrency checks. An event insert failure rolls the mutation back; duplicate requests are idempotent. No independent best-effort call can silently create gaps for covered local actions.
- External boundary: persist an operation intent and stable identifier before initiating a provider mutation, then record a confirmed outcome or an explicit unresolved state. The client persists that identifier across retries; the server binds it to actor, tenant, action and canonical request fingerprint, rejects conflicting reuse, and atomically claims one attempt. Crash or timeout after a claim remains unresolved until independently reconciled. Xero authorisation and sending are separate steps with separately recorded outcomes. If provider evidence cannot resolve an ambiguous response, expose the unresolved state to an administrator, and do not replay. Snapshot upload success alone is not publication; only a successful D1 pointer commit counts.
- UI: newest first, bounded keyset pagination, human-readable wording, UTC timestamps displayed in Europe/London including DST; output via text nodes. An administrator may refresh and load older events. Errors and unresolved records must be visible rather than reported as an empty feed.
- Minimise data. Encrypt/secure transport using existing platform controls; no tokens, note contents, timesheet rows or raw request bodies. Do not promise tamper-proof logging. A retention period and deletion policy remain owner decisions; until agreed, no automated deletion or unapproved backfill.
- Rollout: tests must use isolated data and an isolated Worker/D1, with dispatch disabled and no live provider writes. Reconcile effective production configuration and queue safeguards before any release. Production migrations and deployment need explicit approval because `main` automatically deploys. Verification must distinguish local, isolated hosted and real production evidence.

## Acceptance

1. Each covered D1 mutation and accepted session report appears once with a verified actor, correct target and accurate outcome; failure, retry, concurrency and interruption tests prove no false success or duplicate for covered operations. Browser interruption can prevent a session report, and a token holder can request one; independently complete Microsoft sign-in coverage requires separate provider audit integration.
2. Atomicity tests prove a failed activity insertion rolls back its D1 mutation, and a failed mutation produces no event.
3. An ordinary staff account cannot list the log; admin access, malformed cursors, pagination, HTML injection, DST and UI failure states pass tests.
4. External operations demonstrate confirmed, rejected and unresolved outcomes without replay or fabricated success. Independent Entra/Xero activity is not implied.
5. Local and isolated hosted tests pass; production configuration, migration order, rollback and verification plan are reviewed, and the separately approved release is verified without touching existing queues or live business records.

## Open owner decisions

- How long should activity be retained and who may access it besides full administrators? Proposed initial settings: administrators only, no automatic deletion until a period is approved.
- Is a record of portal sessions enough for “logged in”, or is independent Microsoft Entra sign-in audit coverage required? The latter needs a separate provider permission and scope decision.
- Which additional actions should “etc.” cover beyond the named first-release actions? Start with the named actions and portal Xero invoice changes; extend through an explicit event inventory.
