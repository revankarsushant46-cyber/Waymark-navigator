# Offline verification

Run `python -m unittest discover -s tests -v` from the root. Uses a temporary
SQLite file, an ephemeral loopback HTTP server and mocked demo seeding. No
external requests or attack simulator are involved. Covers landing/tracker
routes, registration collisions, request validation, per-site aggregation,
safe HTML output, representative classifier inputs and chart rendering. The dashboard
uses server-local calendar days (including today) for both 7-day and 30-day
selections; tests check boundary rows, future rows, site isolation, recent feed
and the difference between zero latency and missing data.

## Before deployment

- Add real authentication and account ownership checks for dashboards; filtering
  by site ID alone is not authorization.
- Separate synthetic demo traffic from real telemetry and label it explicitly.
  A heuristic classifier is not verified bot blocking; validate representative
  data before claiming security performance.
- Replace hard-coded loopback tracker URLs with environment-aware URLs and
  define an explicit CORS/origin policy.
- Do not claim GDPR compliance simply from daily hashing; review identifiers,
  retention, consent and data-protection obligations.
- Add database indexes and migrations, rate limits and bounded request times;
  this standard-library development server is not a production API.
