# Portal Activity Production Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver a reliable, administrator-only activity feed for the agreed GMT portal actions, with honest provider boundaries and independently verified production rollout.

**Architecture:** Store immutable, minimised events in D1 with server-verified actors and stable operation identifiers. Couple D1-owned changes to events in atomic D1 batches; separately persist and reconcile external-operation outcomes without replaying uncertain actions. Show the resulting events through an admin-only API and accessible portal page.

**Tech Stack:** Cloudflare Worker and D1/SQLite, JavaScript ES modules, Microsoft Entra authentication, Xero and SharePoint integrations, Node 22 tests and Playwright.

**Spec:** `docs/superpowers/specs/2026-12-14-portal-activity-production-design.md`

## Global Constraints

- Every user can see their own events; full portal administrators and specifically approved Accounts users with a dedicated activity-log role can also see all events; use verified actor identity and distinguish acting on behalf of another employee.
- Never store tokens, note text, attachments, timesheet rows, financial amounts or raw requests in activity entries.
- Portal submission is not proof of delivery; delivery receipt events are future scope. Xero snapshot publication is not a Xero mutation.
- No automatic replay of uncertain external operations; no production queues, provider changes, migrations or deployment without explicit approval.
- No historic backfill or automatic deletion until explicitly authorised; document retention as an open owner decision.
- Preserve existing dirty work and existing dispatch/roster/provider settings; use isolated test resources and disable dispatch.

## Review Focus

- D1 event failure must roll back the associated local mutation, including versions and revision checks (Tasks 2–3).
- An authenticated ordinary user, malformed cursor or forged actor/session ID must not expose other users' data or impersonate them (Tasks 1, 4 and 6).
- A timeout after a provider may have acted must remain unresolved, without replay or an invented success (Task 5).
- A retried request, stale edit or concurrent pointer update must create at most one accurate event (Tasks 2–5).
- Missing invoice number, DST transition, HTML-like names and failed list requests must remain comprehensible and safe (Tasks 3 and 6).

---

### Task 1: Event contract and migration

**Files:** Modify `cloudflare-worker/src/activity-log.js`, `cloudflare-worker/migrations/0024_activity_log.sql` (only if not deployed), `cloudflare-worker/schema.sql`; create `tests/activity-contract.test.mjs`; modify `docs/portal-activity-log.md`.

**Interfaces:** Produce `activityStatement(db, identity, event)` returning a D1 prepared statement, and `listActivity(db, identity, before)` returning `{entries, next}`. Event fields: stable event key, type, actor OID/UPN/name, optional subject OID/UPN, target ID/reference, outcome, server UTC timestamp. Each type has a fixed allowed outcome and reference length.

- [ ] Write failing tests for authenticated actor binding, event-type/outcome allowlist, redaction, same key idempotency, key reuse with a conflicting canonical fingerprint rejection and authorised-viewer-only bounded keyset pagination, including invalid cursors and non-admin denial.
- [ ] Run `node tests/activity-contract.test.mjs`; confirm the contract tests fail against the prototype.
- [ ] Implement the prepared statement and validation, indexes and safe migration. Before altering migration 0024, verify it has never run anywhere; otherwise add a new forward-only migration. Keep table compatible with existing candidate data.
- [ ] Run `node tests/activity-contract.test.mjs && node tests/activity-log.test.mjs`; both pass. Commit this task.

### Task 2: Atomic portal timesheet events

**Files:** Modify `cloudflare-worker/src/index.js`; create `tests/activity-timesheet.test.mjs`; modify `tests/timesheet-daily-records.mjs` only if shared fixtures require it.

**Interfaces:** `saveRecord(env, input, identity, existing)` continues returning `{created, changed}`; internally prepare the existing write/version statements and Task 1's event statement in one D1 `batch`. Add a server-controlled record revision and require a guarded revision compare-and-set for all relevant writes. Use a stable event key bound to the successful revision, not a fresh random key per retry.

- [ ] Write integration tests for first submitted save, material edit, unchanged retry, draft/test, including `testMode` and TEST-prefixed synthetic identities, admin on behalf of another employee, concurrent update and injected failures before, during and after the D1 batch. Assert the exact actor/subject, no duplicate, no activity for rejected/unchanged mutations, and rollback of both record and version if the activity write fails.
- [ ] Run `node tests/activity-timesheet.test.mjs`; confirm it fails on the candidate.
- [ ] Implement the atomic batch while preserving existing validation, ownership, optimistic concurrency and correction queue behavior. A zero-row conditional update is not a SQL error: use a tested in-transaction assertion that aborts the batch before the event insert when the guarded mutation did not change exactly one row. Record only actual portal saves; do not emit delivery success.
- [ ] Run `node tests/activity-timesheet.test.mjs && node tests/timesheet-daily-records.mjs && node tests/timesheet-reconciliation.mjs`; all pass. Commit this task.

### Task 3: Atomic reconciliation events

**Files:** Modify `cloudflare-worker/src/receivables-cell-records.js`, `cloudflare-worker/src/receivables-followup.js`, `cloudflare-worker/src/index.js`; create `tests/activity-receivables.test.mjs`.

**Interfaces:** Cell-entry add, edit and remove operations and changes through `saveFollowup` commit their row and Task 1 event in one D1 batch; event keys use the existing entry UUID and a stable operation/revision identifier. Server resolves an invoice number from the integrity-checked tenant snapshot; if unavailable, store the invoice ID with a reference type so the UI labels it correctly.

- [ ] Write tests for cell-entry add/edit/remove and follow-up note changes, accurately distinguishing entry creation from follow-up updates, retry with identical or conflicting input, stale `updated_at`, tenant mismatch, invoice-number fallback, failed activity insertion and an image uploaded before a failed D1 batch. Assert no duplicate or false event and no deletion of a pre-existing image.
- [ ] Run `node tests/activity-receivables.test.mjs`; confirm the prototype fails.
- [ ] Implement atomic cell-record and follow-up mutations and activity writes. Guard zero-row compare-and-set results inside the batch so they abort before event insertion. Preserve validated image handling, tenant binding, optimistic locking and explicit orphan cleanup/reconciliation; never delete an existing business attachment as a retry shortcut.
- [ ] Run `node tests/activity-receivables.test.mjs && node tests/receivables-cell-records.test.mjs && node --test tests/xero-status-health.test.mjs`; all pass. Commit this task.

### Task 4: Honest session activity

**Files:** Modify `auth.js`, `portal/auth.js`, `cloudflare-worker/src/index.js`, `cloudflare-worker/src/activity-log.js`; create `tests/activity-session.test.mjs`.

**Interfaces:** `POST /api/activity/session` accepts only an opaque session identifier and verified bearer token; the Worker derives the actor. A session event means portal session established, not an independently verified new Entra authentication. Its stable key combines validated actor and session ID; repeated requests are idempotent.

- [ ] Test redirect success, cached session, timeout then retry, page reload, account switch, sign-out, absent/invalid token, forged actor body, duplicate session ID and activity database outage. Confirm one appropriately labelled event per verified reported portal session and no cross-user attribution.
- [ ] Run `node tests/activity-session.test.mjs`; confirm candidate failures.
- [ ] Implement session reporting and retry without blocking sign-in indefinitely; disclose that an interrupted browser can still prevent reporting. If independent Entra sign-in completeness is required, stop for separate approved provider integration instead of asserting it here.
- [ ] Run `node tests/activity-session.test.mjs && node tests/auth-signout-smoke.mjs && node tests/auth-consent-retry-smoke.mjs`; all pass. Commit this task.

### Task 5: Xero and SharePoint outcome reconciliation

**Files:** Modify `cloudflare-worker/src/index.js`, `cloudflare-worker/src/receivables-shared-cache.js`, `cloudflare-worker/src/activity-log.js`; add a forward-only D1 migration and `tests/activity-provider-outcomes.test.mjs`.

**Interfaces:** Persist an operation keyed by stable operation ID with `pending`, `confirmed`, `rejected`, `unresolved` or `partially_confirmed` status. The client persists the ID across retries; the server binds it to actor, tenant, action and canonical request fingerprint, rejects mismatches and atomically claims one attempt. Snapshot publication commits its pointer and activity in one D1 batch with the existing version compare-and-set. Xero invoice actions record the distinct provider-confirmed action and actor; reconciliation may only read provider evidence and update the matching operation.

- [ ] Test provider rejection, confirmed success, timeout before provider call, timeout after possible provider success, retry of same operation, provider read unavailable, conflicting operation-ID reuse, concurrent claim, authorisation success followed by email failure/timeout, snapshot file upload without pointer commit and concurrent pointer update. Assert only confirmed successes display as completed and no uncertain financial/email action is replayed.
- [ ] Run `node tests/activity-provider-outcomes.test.mjs`; confirm candidate failures.
- [ ] Implement persisted intent and outcome with explicit unresolved handling, and track Xero authorisation and email as separate steps. Use an in-batch assertion to abort a zero-row pointer compare-and-set before inserting its event; checking D1 metadata only after the batch is too late. Do not infer Xero success from an upload, token refresh or HTTP transport alone; map response to the requested invoice/action. Preserve existing Xero audit and return semantics, including an explicit unresolved response when applicable.
- [ ] Run `node tests/activity-provider-outcomes.test.mjs && node tests/receivables-shared-cache-integration.test.mjs && npm run test:xero:integration-contract && node --test tests/xero-status-health.test.mjs`; all pass. Commit this task.

### Task 6: Administrator feed and UI

**Files:** Modify `portal/activity.html`, `portal/activity.js`, `portal/dashboard-updates.js`, `cloudflare-worker/src/index.js`; extend `tests/activity-ui.test.mjs`; create `tests/activity-access.test.mjs`.

**Interfaces:** `GET /api/admin/activity?before=<id>` returns Task 1 `{entries,next}`; each UI row renders actor, action-specific outcome, typed target when available and UK-local timestamp. Every validated user can query their own events; only `isAdmin` or a dedicated explicitly assigned activity-log role may query all events. Xero access alone is insufficient.

- [ ] Test administrator, specifically approved Accounts, unapproved Accounts and ordinary staff own/all API authorization, browser direct navigation, retries and error states, cursor validation, pagination after inserts, XSS-like actor/reference text, missing references, daylight-saving transition and a visible unresolved-provider outcome.
- [ ] Run `node tests/activity-access.test.mjs && node tests/activity-ui.test.mjs`; confirm failures until implemented.
- [ ] Implement accessible status/refresh/pagination and text-node rendering; do not expose raw error bodies or incorrectly label Xero snapshot refresh as an Xero change.
- [ ] Run both tests plus `npm run test:pages:public-root`; all pass. Document the existing dashboard smoke-test heading mismatch against unchanged `d2857bc`; repair the test only if its expected contract is demonstrably stale and independently review that fix. Commit this task.

### Task 7: Isolated integration and release preparation

**Files:** Create `docs/portal-activity-release-checklist.md`, `tests/activity-hosted-contract.mjs`; modify `.github/workflows/deploy-cloudflare-worker.yml` and relevant existing tests.

**Interfaces:** Hosted contract accepts an explicitly configured isolated base URL, isolated D1 and synthetic test principals; it requires positive attestation of the isolated account, Worker version, D1 database binding and provider mock, rejects aliases to production, and makes no real provider mutations. Release checklist records exact candidate SHA, migration list, effective flags and before/after evidence.

- [ ] Write a failing hosted contract for admin/non-admin, complete synthetic session, timesheet and reconciliation events, retry/atomic failure and provider `confirmed`/`unresolved` simulations. Add focused local suites to CI.
- [ ] Verify the harness refuses production endpoints and dispatch-enabled environments. Run the tests against local fixtures first; expected PASS without production network writes.
- [ ] Inventory current deployed Worker vars, D1 migrations, dispatch queue and roster read-only; compare with candidate and `--keep-vars` semantics. Record release blockers, privacy/retention decision, isolation proof, migration order, backup/forward-fix plan and safe rollback limits. Do not drain, replay or mutate the existing timesheet queue.
- [ ] Run full focused suites and isolated hosted contract. Record PASS/FAIL/BLOCKED for each, actual test principal/resource IDs, candidate SHA and observed provider boundaries. Commit this task.

### Task 8: Approved release and production verification

**Files:** Update `docs/portal-activity-release-checklist.md` with evidence; no production change occurs as part of writing this plan.

**Interfaces:** Merge to `main` triggers both Pages deployment and Worker workflow, including remote D1 migrations; the candidate SHA and migration set must match the reviewed release.

- [ ] Confirm Tasks 1–7 pass, the initial approved Accounts assignees are resolved, no unresolved regressions affect release, and exact production effective settings and queue state were reviewed. Prepare an explicit release request identifying automatic deployment and migrations.
- [ ] Only after explicit release approval, merge the verified branch; monitor both GitHub workflows and confirm the exact deployed Worker/Pages versions and migration results. If any step fails, stop and preserve state; do not retry external operations blindly.
- [ ] Verify administrator access and non-admin denial using designated accounts; confirm a separately authorised, low-impact portal-session event and compare the visible event with the server-side source. Test business mutations only with explicitly authorised safe records; never submit a live timesheet, edit a real invoice or drain a queue as a smoke test.
- [ ] Record hosted production evidence and remaining limitations; verify remote `main`, then remove obsolete feature branches only when safe. Production ready means all approved acceptance gates pass, not merely that deployments succeeded.
