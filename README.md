# Repository projects

- **[Waymark Navigator](waymark/README.md)** — experimental local-first, read-only link-navigation graph, deterministic route planning and verified replay. Separate Node/Chromium module; start from its own guide.
- **ZeroTrack Analytics** — existing Python analytics project, preserved below with its original entry point and architecture.

---

<div align="center">

# ◉ ZeroTrack

**Web analytics, built from first principles.**

[![Offline CI](https://github.com/revankarsushant46-cyber/ZeroTrack/actions/workflows/ci.yml/badge.svg)](https://github.com/revankarsushant46-cyber/ZeroTrack/actions/workflows/ci.yml)
![Python](https://img.shields.io/badge/Python-3.12-3478bf)
![Storage](https://img.shields.io/badge/Storage-SQLite-155e75)
![Dependencies](https://img.shields.io/badge/Python%20runtime%20deps-0-16a34a)

**Own your dashboard. Understand your traffic. Inspect every layer.**

</div>

ZeroTrack is a small self-hostable analytics development system with built-in account
ownership, SQLite persistence, a lightweight browser collector and custom SVG
visualization. It is built entirely with Python's standard library and vanilla JS.

> **Production-readiness milestone, not a production SaaS release.** Real deployment
> still requires an audited TLS gateway, abuse controls, durable backups, retention,
> operational monitoring and further security review. The bounded development server binds
> only to loopback. No external model, provider or customer data is required to test it.

## ✦ Features

| Layer | Implemented |
|:--|:--|
| Local server | Bounded concurrent connections, body inactivity timeout and best-effort overload responses |
| Account access | Server-side email/password signup/login; salted scrypt; revocable, time-limited sessions; private per-account site list |
| Site separation | Live sites begin empty; separately labeled synthetic demo sites never accept collector events |
| Collection | Exact registered HTTP(S) origin checks, JSON/body validation, bounded event fields, asynchronous browser delivery |
| Analytics | Calendar-aligned 7/30-day metrics, SVG history chart and recent event feed |
| Visitor grouping | Site-keyed HMAC pseudonyms rotate each UTC day; the application does not persist raw IP/User-Agent |
| Scoring | Transparent Gaussian Naive Bayes calculation in log space, with hand-chosen parameters |
| Persistence | SQLite WAL, consistent dashboard snapshots, indexed owner/site lookups and transactional demo creation |

## Architecture

```mermaid
flowchart TD
    Owner["Account owner"] -->|Same-origin JSON| Auth["Signup / login / logout"]
    Auth -->|Opaque HttpOnly session| Sites["Private site management"]
    Sites -->|Ownership checked| Dashboard["Private HTML / SVG dashboard"]
    Browser["Configured website origin"] -->|No credentials · event JSON| Collector["Bounded event collector"]
    Collector --> Validator["Live site + origin check"]
    Validator --> Pseudonym["Per-site daily HMAC"]
    Validator --> Score["Log-space heuristic score"]
    Pseudonym --> DB[("SQLite")]
    Score --> DB
    Sites --> DB
    DB --> Dashboard
```

The site identifier in a public tracker is **not** a credential. Read access to a
dashboard requires an authenticated account owning that site. The collector uses
browser Origin, which restricts ordinary browser requests, but is **not a proof of
domain ownership or bot-resistant ingest authentication**: custom HTTP clients can
forge it. The development server must not be exposed directly to the internet.

## Run locally

Python 3.12, no third-party Python runtime packages.

```bash
git clone https://github.com/revankarsushant46-cyber/ZeroTrack.git
cd ZeroTrack
python zerotrack.py
```

Open **http://127.0.0.1:8081** (not localhost; the server checks the configured Host).
Create a fictional test account with a password of 12–128 characters, select Add
site and enter the exact origin, e.g. `https://example.test`.

- Choose **synthetic demo** to view fictional seeded metrics.
- Leave it unchecked for an empty live site. Only a matching registered origin can
  submit events. No account credentials are sent by the tracker.

The app creates `analytics.db`; Git ignores it. To use a separate database, set
`ZT_DATABASE` to a filesystem path before launch. Protect the database and its
backups because they contain credentials' hashes, sessions' hashes, site keys and
analytics data.

### Test the collector without a website

After creating a live site, copy its identifier from the installation snippet.
Use **synthetic metadata only**. Example (replace SITE_ID):

```bash
curl http://127.0.0.1:8081/api/track \
  -H 'Content-Type: text/plain' \
  -H 'Origin: https://example.test' \
  -d '{"site_id":"SITE_ID","path":"/demo","load_time":1200,"interactions":12}'
```

This is a local development demonstration, not authenticated proof of a visit.
The tracker itself resolves the collector URL from its own script URL and captures
the script element synchronously. It uses a simple cross-origin fetch with
`credentials: omit`; a remotely hosted site cannot safely use a visitor's loopback
address as a production collector. A deployed collector needs a real HTTPS origin.

### Endpoints

| Method/path | Access |
|:--|:--|
| GET / | Public landing |
| GET /auth | Signup/login |
| POST /api/signup, /api/login | Same-origin JSON, create/rotate session |
| POST /api/logout | Revoke current opaque session |
| GET /sites, /api/sites | Authenticated owner's sites |
| POST /api/register | Authenticated, JSON `{"origin":"https://example.test","demo":false}` |
| GET /dashboard?site=…&days=7 | Authenticated owner; 7 or 30 days |
| GET /track.js | Public browser loader |
| POST /api/track | Live site only, exact Origin, bounded text/plain JSON |

Cookies are host-only, HttpOnly, SameSite=Lax; session lifetime is 12 hours.
Sessions are digested at rest; signing in rotates a supplied session and logout
revokes it. HTTPS deployments can set `ZT_PUBLIC_ORIGIN=https://analytics.example`
for fixed generated URLs and Secure cookies. This does not turn on TLS itself:
a correctly configured TLS reverse proxy and production-grade server are still required.

## Verification

```bash
python -m unittest discover -s tests -v
```

Offline tests run against a temporary database and real loopback HTTP requests.
They exercise account boundaries, revocation and expiration, authentication failures,
cross-origin management rejection, live vs demo isolation, pseudonym scope, migration,
invalid payloads, correct calendar aggregates, escaping and SVG generation;
  bounded connection saturation/recovery, SQLite write contention and atomic rollback,
  and a concurrent-write dashboard snapshot check.

- [CI workflow](.github/workflows/ci.yml)
- [QA and deployment checklist](QA.md)
- [Standard-library architecture notes](STDLIB.md)

### Important limits

- **Not bot blocking.** Scores are heuristic estimates; no verified classifier,
  DDoS protection or infrastructure capacity measurements.
- **Not anonymous.** Daily pseudonyms are not unique people, no persistent tracking
  cookie is used by the collector, and paths/UTM source can still be sensitive.
  Automatic deletion, privacy policy, consent obligations and data protection
  requirements must be addressed before use on real visitors.
- **Not multi-node SaaS.** The standard-library server is single-process with eight
  concurrent connections by default. It rejects excess connections best-effort and
  uses SQLite WAL for reader snapshots; sustained slow requests can still consume
  all slots. It is suited to local use, not internet-facing traffic. There is no password reset, MFA, email
  verification, abuse rate limiting or SSO. Account site creation is capped
  at 50 sites with at most 3 demos; this is not a substitute for service-wide quotas.
- **Legacy database.** Existing pre-auth sites remain in SQLite as `legacy` and
  are not exposed or claimed by new accounts. No data is automatically deleted or
  transferred. Administrators would need a separately verified ownership migration.
- Synthetic examples and mocked UI illustrate functionality, not real traffic.

## Team Brand New Day

Sushant R Revankar · Preetham S · Sai Pranav Venkatesh · Preetham Y Aradhya

Built for the Package Killer challenge, with inspectable standard-library
components rather than unverified claims of enterprise readiness.
