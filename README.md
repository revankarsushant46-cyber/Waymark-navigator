# 📊 ZeroTrack Analytics

**A standard-library web analytics prototype with custom SVG visualization and heuristic bot scoring.**

ZeroTrack explores how far a small, self-contained Python system can go without heavyweight server frameworks, charting dependencies or machine-learning libraries. Built for the Package Killer hackathon track, it combines a loopback HTTP server, SQLite storage, a lightweight JavaScript tracker and an analytics dashboard.

> **Prototype status:** for local development and demonstration. It is not a production analytics service or verified bot-blocking system.

## What it does

- Registers a sample site and populates a demonstration dashboard with synthetic traffic.
- Accepts page-view metadata through a JSON endpoint, including navigation path, timing, interaction count and campaign source.
- Aggregates per-site results for the last 7 or 30 server-local calendar days.
- Draws the dashboard charts using SVG generated in Python, without a third-party charting library.
- Estimates bot probability using a Gaussian Naive Bayes calculation with hand-chosen model parameters.
- Uses a daily rotated hash of IP and User-Agent instead of a tracking cookie for visitor grouping.

```
Browser tracker / demo registration
          ↓
Python HTTP server → request validation → SQLite
          ↓
Bot probability + per-site aggregation
          ↓
Server-rendered HTML / SVG dashboard
```

## Quick start

Prerequisite: Python 3.12 (used in CI). No third-party Python dependencies are required.

```bash
git clone https://github.com/revankarsushant46-cyber/ZeroTrack.git
cd ZeroTrack
python zerotrack.py
```

Open **http://127.0.0.1:8081**, follow the onboarding flow, and enter a fictional site such as `example.test`. Registration seeds synthetic demo traffic so the dashboard is populated immediately. This data does **not** represent actual website visits.

The app creates `analytics.db` in its working directory. It is ignored by Git.

### API interaction

The endpoints can be explored locally without embedding a tracker in a real website:

| Endpoint | Purpose |
| --- | --- |
| `GET /` | Landing page |
| `POST /api/register` | Create an example site; accepts `{"domain":"example.test"}` |
| `GET /track.js` | Development tracking script |
| `POST /api/track` | Record page metadata for a registered site |
| `GET /dashboard?site=<site_id>&days=7` | Show a site's 7-day dashboard (also accepts 30 days) |

The tracker currently targets a hard-coded loopback URL; arbitrary website integration and reliable browser collection need further work.

## Verify the project

```bash
python -m unittest discover -s tests -v
```

The [CI workflow](.github/workflows/ci.yml) runs the offline suite on Python 3.12. Tests use a temporary SQLite database and loopback HTTP server to cover representative classifier inputs, SVG generation, request validation, registration, HTML escaping, site isolation and calendar-window aggregation.

Read [QA.md](QA.md) for verification boundaries and deployment prerequisites. [STDLIB.md](STDLIB.md) contains the original hackathon architecture notes; its package-size comparisons and compliance statements should not be treated as independently verified measurements or legal assurances.

## Technical boundaries

- Bot scores are a heuristic signal based on fixed model parameters, not validated security detections or blocking.
- Daily hashes are pseudonymous identifiers, not proof of anonymity or GDPR compliance.
- Registration currently mixes synthetic demonstration traffic with telemetry. Separate and label these before real use.
- Dashboard site IDs are not authentication. A deployable service needs genuine account ownership checks, a restrictive origin policy, request limits, a production server and data-retention controls.

## Team

**Team Brand New Day** — Sushant R Revankar, Preetham S, Sai Pranav Venkatesh and Preetham Y Aradhya.

---

**Package Killer challenge:** learn what is possible when the essential components are implemented from first principles, rather than claiming that standard libraries alone make a service production-ready.
