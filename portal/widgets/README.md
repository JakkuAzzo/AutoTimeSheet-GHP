# Dashboard widget sources

The redesigned dashboard preview is assembled from `record-day.html`, `my-work.html`, `statistics.html` and `shared-calendar.html`. Edit one source fragment and run `node tools/render-dashboard-widgets.mjs`; commit both the fragment and the updated `portal/design-preview.html`. The Pages build checks that they match. The regular dashboard uses the previous layout until audience-based layout selection is implemented and verified.

These fragments are build-time sources, not standalone drop-in widgets: their existing controllers currently use document-level selectors and expect one instance, the authenticated portal shell and its existing scripts. They must not be embedded in public pages. Public widgets must have separate non-sensitive data sources and must never call protected portal APIs without the existing server-side authorization.

The dashboard footer shows the selected work setting, not geolocation. It makes no automatic location request. Access checks, clock transport, records, calendar and role rules are owned by existing application code, not these fragments.
