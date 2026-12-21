# Website and portal manager release checks

Candidate initially reconciled with production main `1967742bb5b8752566666ca54a01e91aed22c84c`; check the current merge base again before release. The existing draft worktree and paused Google-hours work remain separate.

Passed locally: 19 announcement, appearance, widget, personal-design and Tools access tests; Pages build and deployment contracts; job-card access policy; Xero integration and existing receivables tests; marketing contract; weekly current-day default. Safari inspected the reconciled manager against a synthetic local API and confirmed page controls, widget movement and banner placement preview. This is not evidence of real sign-in or live data persistence.

Release blockers:
- Isolated resources now exist: `gmt-manager-staging-20261221` D1 and Pages and `gmt-manager-staging-api-20261221` Worker. The Worker allows only appearance, announcement and access routes, with no production delivery credentials or scheduled handler. The published staging site uses a restricted connection policy and empty calendar data. The Microsoft SPA redirect is not registered: Safari sign-in returned AADSTS50011. Any redirect change needs explicit action-time approval and sign-in to the Entra administrator account. Verify deployed versions against the exact candidate before role testing.
- In Safari, check real administrator, ordinary staff and engineer roles, personal-choice isolation, blocked admin routes, persistent saves and reloads, account switching, responsive layouts and preserved workflows. No synthetic role fixture substitutes for those checks.
- Reconcile live Worker configuration and D1 migration state. Avoid overwriting provider-side changes or the existing holiday announcement. Confirm the authoritative staff roster and all secrets/variables without exposing them.
- The current Pages and Worker deployment workflows start independently on main; establish an ordered rollout and rollback plan before release so new Pages and the updated API/migrations are compatible throughout deployment.
- Unsaved heading preview works in a local synthetic Safari check. Verify dimensions, positions, resetting defaults and page groups, including responsive layouts. Widget replacement remains incomplete. Engineer targeting uses a configured verified group claim and is disabled without one; identify the actual group and verify claims and real membership before enabling it. Missing or overage group claims must fall back safely.
- Google Business Profile integration is paused. Its draft code and migration are excluded from this candidate.

Do not merge or deploy until these checks pass. Existing Chromium-based workflow tests are not a substitute for Safari under the user's browser instruction.
