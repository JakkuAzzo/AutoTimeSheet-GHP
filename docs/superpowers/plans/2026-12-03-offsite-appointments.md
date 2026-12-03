# Off-site appointments implementation plan

**Goal:** Book and assign off-site appointments, and record engineer arrivals and departures without creating timesheet records.

**Architecture:** Store appointments, assignments and attendance separately from legacy approval/payroll tables. Expose authenticated, retry-safe APIs, render appointments on the shared portal calendar, and add an appointment attendance mode to the dashboard. Preserve existing payroll and historical off-site records.

**Tech Stack:** Cloudflare Worker, D1/SQLite, vanilla JavaScript and HTML.

- [ ] Test appointment creation, assignment, attendance identity, retries and payroll isolation against SQLite; implement the protected service and migration.
- [ ] Replace the off-site booking page with the requested fields and recent entries.
- [ ] Add appointment display and assignment to the shared portal calendar.
- [ ] Add appointment selection, site staff details, editable time, location and arrival/departure submission to the dashboard.
- [ ] Run backend, UI and existing calendar/clock regression checks; report deployment and live-service limits.
