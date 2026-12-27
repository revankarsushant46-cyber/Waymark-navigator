# ZeroTrack verification and production checklist

## Offline verification

`python -m unittest discover -s tests -v` uses Python 3.12 and temporary
SQLite databases, with real loopback HTTP requests.

- Authenticated session issuance, account/site ownership, revocation and expiry.
- Session digest and salted password storage; duplicate accounts and invalid credentials.
- JSON-only management endpoints, exact configured Host and management Origin.
- Live collection scope and exact Origin; opt-in synthetic demo isolation.
- Site/day HMAC pseudonyms; no raw IP or user-agent stored by the application.
- Strict bounded JSON payload, duplicate-key/invalid telemetry rejection.
- Legacy schema migration: unverified old site owners remain inaccessible.
- Calendar boundary aggregation, SVG, escaping, and deterministic score checks.
- Demonstration traffic and actual collector events deliberately separated.

The current implementation's standard-library HTTP server runs on 127.0.0.1.
It is not an internet-facing production server. No actual website browser
integration, load test, deployed TLS configuration, or real bot classification
validation is implied by these tests.

## Deployment prerequisites — not implemented/verified

1. TLS termination and a vetted production HTTP server, strict configured Host,
   request/header/body limits and worker/timeouts at the gateway.
2. Login/signup/inbound event rate limits and abuse controls; verified account and
   domain ownership, reset/recovery, MFA where appropriate, and operational review.
3. Tenant and site quotas, session/key rotation and deletion, data retention,
   access/audit logging, protected backups, restore testing and migration tooling.
4. Security review of the browser and backend, CSP without inline scripts, dependency
   and platform patching, and integration/load testing with synthetic data only.
5. Privacy review before real visitor telemetry. Origin checks are not source
   authentication; nonbrowser clients can forge Origin. Pseudonymous identifiers
   are not anonymity. A raw path or campaign field can contain sensitive data.

The existing SQLite database is preserved but old sites without real verified
accounts are marked legacy/inaccessible. Do not silently associate those sites with
new accounts. Run any future migration only after verifying ownership.
