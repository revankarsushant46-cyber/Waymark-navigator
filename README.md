<div align="center">

# Waymark Navigator

**Map the links. Plan the route. Verify every hop.**

![Version](https://img.shields.io/badge/Experiment-v0.9.1-14685e)
![Node](https://img.shields.io/badge/Runtime-Node%2022%2B-354f52)
![Engine](https://img.shields.io/badge/Browser-Chromium-47655b)

[Getting started](#quick-start) · [Architecture](#architecture) · [Developer guide](waymark/README.md) · [CI workflow](.github/workflows/waymark.yml)

</div>

Waymark Navigator is a local-first experiment in **inspectable web navigation**.
Capture an eligible hyperlink graph, calculate a deterministic minimum-cost
route, export a portable `.waymark` file, and verify each hop in a fresh browser
context. Compare a saved route against a new graph before deciding whether to
replan it.

> **Safe experimental scope:** v0.9.1 runs only on explicitly owned, read-only
> numeric-loopback HTTP fixtures. It is not a general-purpose web crawler, an
> account automation agent or a deployed SaaS. No CAPTCHA bypass, external
> websites, form submission, credential capture or arbitrary page scripting.

## What is implemented

| Capability | How it works |
| :-- | :-- |
| Link discovery | Bounded traversal, observed redirects, deduplicated paths, conservative barrier detection |
| Route planning | Deterministic Dijkstra shortest paths; cost counts document GET hops, not network latency |
| Visual workspace | Separated observed route lanes (Yen k-shortest), redacted rejection evidence, explicit document exclusions, Dijkstra trace playback, local graph/route presets, manual flags/history and export |
| Verified replay | Check current link, expected redirect chain and destination; stop before requesting unexpected redirect targets |
| Offline drift audit | Compare route steps against fresh capture evidence, with changed / not-observed / matched results and optional candidate route |
| Outage sensitivity | Recompute shortest alternatives for each baseline document target, including shared redirect dependencies |
| Resource bounds | Configurable request limit, bounded pages, redirect hops, per-document HTML and aggregate body/HTTP wait budgets |

## Quick start

Requirements: Node.js 22+, npm and Playwright's Chromium runtime.

From the repository root:

```sh
cd waymark
npm install
npx playwright install chromium
npm run demo
```

In a second terminal in `waymark/`:

```sh
node cli.mjs discover --origin http://127.0.0.1:4180 --start / --owned-local --out map.json
node cli.mjs plan --graph map.json --from / --to /guide --out guide.waymark
node cli.mjs replay --origin http://127.0.0.1:4180 --owned-local --route guide.waymark --out verified.json
npm run workspace
```

Open **http://127.0.0.1:4175** to inspect the graph and export a route.
The example site is fictional and serves only on loopback. All navigation and
replay run through the CLI, not the workspace.

## Architecture

```mermaid
flowchart LR
    User["Explicit owned fixture"] --> Gate["Bounded HTTP GET gate"]
    Gate --> Parser["Offline Chromium DOM parser"]
    Parser --> Graph["Validated link graph"]
    Graph --> Plan["Dijkstra route planner"]
    Plan --> Route["Versioned .waymark JSON"]
    Graph --> Workspace["Visual workspace"]
    Workspace --> Route
    Route --> Replay["Fail-closed replay"]
    Replay --> Gate
    Route --> Audit["Offline drift audit"]
    Graph --> Audit
```

Only the HTTP gate retrieves documents. The browser context is fresh, offline
and script-disabled; verified bounded HTML is fulfilled internally rather than
allowing browser egress. The adapter contract separates graph/replay algorithms
from the browser implementation. All persisted routes use strict, versioned JSON.

The default run is limited to 32 pages, 32 links per page, 96 document GETs
(configurable lower), three redirects per navigation 1 MiB HTML per document, 16 MiB aggregate eligible HTML body work, and 30 seconds aggregate HTTP waiting by default (not total browser runtime or RAM).
Barrier/path checks are heuristics, not a complete security sandbox. Owned
fixtures must contain no sensitive or mutable actions.

## Verify

```sh
cd waymark
npm test
```

The suite includes independent exhaustive route-cost comparisons, strict
artifact validation, real HTTP bounds, actual Chromium replay and interception,
CLI workflows, and visual workspace export/mobile layout. CI runs separately for
Waymark and the original analytics application.

**Blood Browser is a future experiment, not an installed or benchmarked backend.**
The current implementation uses Chromium. See the developer guide for the
isolated adapter requirements and resource comparison methodology.

## Browser extension

**[Download Waymark Navigator v0.9.1 (extension + local runner ZIP)](downloads/Waymark-Navigator-v0.9.1.zip)** · [SHA-256 checksum](downloads/Waymark-Navigator-v0.9.1.zip.sha256)

Extract the archive, load its `waymark-extension` folder in Edge/Chrome Developer mode, and optionally follow the local runner setup guide in `waymark-runner/native/README.md`. This is a repository-hosted, reproducible archive (not an expiring CI artifact). No registry edits are performed by the download itself. See `waymark/release/package-release.mjs` to rebuild and verify the ZIP.


The optional isolated native runner now connects the extension to a locally installed Chromium engine, for explicitly owned loopback fixtures only. Per-tab jobs, redacted capture evidence, route selection, document exclusions and local route library; no browser-profile sharing or remote crawling. Follow the [native setup](waymark/native/README.md) and [extension guide](waymark/extension/README.md).

## Documentation

- [Complete Waymark developer guide](waymark/README.md)
- [Product direction](waymark/PRODUCT.md) · [Design system](waymark/DESIGN.md)
- [Engine source](waymark/lib/) · [Tests](waymark/tests/)
- [Waymark CI definition](.github/workflows/waymark.yml)

## Original ZeroTrack project

The original Python/SQLite cookieless analytics development system is retained
in this repository, including its entry point, history, tests and team credits.
Its full original documentation is preserved in [ZEROTRACK.md](ZEROTRACK.md);
the analytics verification workflow remains unchanged.
