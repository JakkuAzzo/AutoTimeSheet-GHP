# Portal activity release checklist

Status: **NOT READY**. Evidence below is scoped to the candidate under development and is not a deployment approval.

## Verified on 14 December 2026

- Local SQLite and browser fixtures cover the event contract, personal/shared access, timesheet and receivables atomic writes, portal-session retry, Xero request claims, partial outcomes and response handling. A local Wrangler/workerd D1 fixture passed a successful update, stale compare-and-set and failed event insert with rollback. These are local fixtures, not hosted provider evidence.
- The active production Worker was `8bdd01aa-1a60-4695-845b-745a6e27d5ee`; its `DB` binding was the production `gmt-portal` D1. Effective `DISPATCH_ENABLED=true` and `PAY_MONTH_REPLAY_READY=false`. A read-only queue count showed 18 `queued` and 2 `skipped`; no queue rows were changed. Those settings do not prove the queue is held or delivery is safe.
- The live roster matched the repository roster when read and compared on 14 December. All 28 repository plaintext variables matched the live values, while five additional live-only administrator and operations configuration variables were present; preserve them with `--keep-vars` and verify the deployed values. Recheck immediately before any release because either can change.
- Production D1 reported migrations `0024` through `0030` pending; the candidate subsequently added `0031`. Reconfirm the entire list immediately before release. The user has not approved their application; no migration or production deployment has been performed by this task.
- The repository workflow applies remote D1 migrations and deploys the Worker on a push to `main`; the Pages workflow also deploys. Re-check the exact candidate SHA, workflow and effective bindings before requesting release approval.
- The dashboard and `portal-role-access` smoke tests failed against untouched upstream `d2857bc`. The role fixture was updated to the existing paginated query and new activity role and now passes locally. The dashboard smoke test remains unresolved.

## Release gates

- [ ] **BLOCKED — hosted isolation:** A test-only gateway and signed isolation checks have passed against local workerd and D1, including repeat runs. No isolated Worker/version, fresh D1 binding, attestation key or provider mock has been provisioned for this feature, and no hosted end-to-end test has passed. The simulated provider uncertainty check exercises the real operation-claim logic, not a real Xero write. See [isolated test preparation](portal-activity-isolated-test.md).
- [ ] **BLOCKED — uncertain Xero outcomes:** An unresolved operation remains locked and visible. A confirmed action remains locked until the initiating authorised Xero user explicitly acknowledges it after review, so a lost response cannot silently trigger a second invoice. The page can read current Xero invoice status, but that status cannot establish the causal outcome of a timed-out request. Define and test an owner-approved recovery procedure before rollout; do not manually clear, replay or change live operations during this task.
- [ ] **BLOCKED — pending images:** Failed image uploads remain in `receivables_pending_images` for reconciliation. The candidate provides a permission-checked inspection list and the procedure below; hosted validation remains outstanding. Never delete an existing SharePoint object heuristically.
- [ ] **BLOCKED — approved Accounts viewers:** A dedicated activity-viewer role is available but no individual has been granted it. Confirm the intended Accounts identities and ensure the account-address validation covers their actual sign-in domains.
- [ ] **BLOCKED — final evidence:** The independent local review identified five important findings and the candidate includes fixes and focused regression tests. The later test-only gateway was not part of that review. The complete suite and hosted checks must pass on the exact release candidate, including D1 batch behaviour, scope isolation and Xero operation recovery.
- [ ] Resolve or explicitly disposition the pre-existing dashboard smoke-test failure with evidence; run all focused local and isolated hosted suites on the exact release SHA.
- [ ] Verify the currently active production Worker, effective variables, database binding, roster, migration state and queue state again immediately before any release. Preserve live values and do not replay, drain or otherwise change the queue.
- [ ] Prepare migration, backup, rollback/forward-fix and verification steps. Secure explicit approval for the exact SHA, D1 migrations and automatic Worker/Pages deployment; approval of implementation does not by itself execute that release.
- [ ] After any authorised release, verify the deployed versions, migration results, personal and shared access with designated accounts, and a separately authorised low-impact session event. Do not submit real timesheets, edit real invoices, send email or change real queue items merely to smoke-test logging.

The owner selected portal sessions rather than independent Microsoft Entra sign-in events, personal activity for all users plus a shared view for administrators and approved Accounts users, and no automatic activity deletion for now.

## Pending image review procedure

An administrator or approved Xero user can view their own pending uploads; a full administrator with Xero access can select the shared view. Record the upload ID, entry ID and time. A pending row may represent an upload still in flight, an unsuccessful upload, or a SharePoint object whose D1 entry did not commit; it is not proof of an orphan. An authorised operator must first verify the exact corresponding D1 record and SharePoint item and preserve any live entry or shared object. Do not delete an object or clear a pending row during this task; agree a record-specific recovery action and obtain separate approval where needed. Recheck the record and active requests immediately before any recovery.
