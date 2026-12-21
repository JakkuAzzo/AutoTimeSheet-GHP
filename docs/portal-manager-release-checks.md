# Website and portal manager release checks

Candidate reconciled locally with production main `1967742bb5b8752566666ca54a01e91aed22c84c`. The existing draft worktree and paused Google-hours work remain separate.

Passed locally: 19 announcement, appearance, widget, personal-design and Tools access tests; Pages build and deployment contracts; job-card access policy; Xero integration and existing receivables tests; marketing contract; weekly current-day default. Safari inspected the reconciled manager against a synthetic local API and confirmed page controls, widget movement and banner placement preview. This is not evidence of real sign-in or live data persistence.

Release blockers:
- Obtain an isolated staging Worker and D1 with no production data or delivery bindings, plus a working Microsoft sign-in redirect for the preview. The existing Worker preview base has no database binding; the local environment has no Cloudflare API credential. Do not repurpose another workstream's test Worker.
- In Safari, check real administrator, ordinary staff and engineer roles, personal-choice isolation, blocked admin routes, persistent saves and reloads, account switching, responsive layouts and preserved workflows. No synthetic role fixture substitutes for those checks.
- Reconcile live Worker configuration and D1 migration state. Avoid overwriting provider-side changes or the existing holiday announcement. Confirm the authoritative staff roster and all secrets/variables without exposing them.
- The current Pages and Worker deployment workflows start independently on main; establish an ordered rollout and rollback plan before release so new Pages and the updated API/migrations are compatible throughout deployment.
- Widget replacement, unsaved widget previews and verified engineer audience targeting remain incomplete. Do not label these as available.
- Google Business Profile integration is paused. Its draft code and migration are excluded from this candidate.

Do not merge or deploy until these checks pass. Existing Chromium-based workflow tests are not a substitute for Safari under the user's browser instruction.
