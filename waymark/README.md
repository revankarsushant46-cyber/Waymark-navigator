<div align="center">

# Waymark Navigator

**Map the links. Plan the route. Verify every hop.**

[![Waymark CI](https://github.com/revankarsushant46-cyber/Waymark-navigator/actions/workflows/waymark.yml/badge.svg)](https://github.com/revankarsushant46-cyber/Waymark-navigator/actions/workflows/waymark.yml)
![Version](https://img.shields.io/badge/Experiment-v0.8-14685e)
![Scope](https://img.shields.io/badge/Scope-owned%20loopback%20fixtures-47655b)

</div>

Waymark is an experimental developer-oriented **read-only navigation graph and
route replay tool**. It maps eligible hyperlinks, computes minimum HTTP GET-hop
routes using Dijkstra's algorithm, and exports a versioned, inspectable
`.waymark` file. Replay stops if the observed link or verified redirect chain
is missing or changed.

**v0.8 deliberately supports only explicitly owned, read-only numeric-loopback
HTTP fixtures** (e.g. `http://127.0.0.1:4180`). It does not crawl arbitrary
websites, automate accounts, click buttons, submit forms, capture credentials,
solve CAPTCHA, or attempt bot-detection evasion.

## Use it

Requirements: Node 22+, npm, Playwright and its Chromium runtime. We pin
Playwright 1.62.1 (whose core dependency is pinned by the package). Install
only in your local isolated development environment:

```sh
cd waymark
npm install
npx playwright install chromium
# Linux may also need: npx playwright install --with-deps chromium
```

Terminal 1 — start the fictional owned fixture:

```sh
npm run demo
```

Terminal 2 — capture, plan, replay:

```sh
node cli.mjs discover --origin http://127.0.0.1:4180 --start / --owned-local --out map.json
node cli.mjs plan --graph map.json --from / --to /guide --out guide.waymark
node cli.mjs replay --origin http://127.0.0.1:4180 --owned-local --route guide.waymark --out verified.json
```

### Document outage sensitivity (offline)

```sh
node cli.mjs contingency --graph map.json --from / --to /guide --out contingency.json
node cli.mjs plan --graph map.json --from / --to /guide --avoid-path /docs --out alternate.waymark
```

For each distinct document GET along the baseline shortest route (including
endpoints and every redirect target), remove all observed edges whose source
or requested path depends on that document, then recompute the shortest route.
This prevents an alias sharing an unavailable redirect hop from being treated
as a valid backup. An unavailable endpoint has no alternate. Results report
cost, extra GET hops and number of steps, or no observed alternate. Capture
status is retained; reports indicate evidence, not proof of live availability
or measured reliability. The model assumes a single unavailable document and
otherwise unchanged graph, not newly changed redirects. The bounded browser
workspace allows explicit selection and export of a scenario; no navigation
occurs. `contingency` returns 0 when baseline analysis succeeds, even if some
cases have no alternate; 2 if no baseline route exists.

### Audit route drift (offline)

After changing a fixture, capture a fresh graph and compare the old route:

```sh
node cli.mjs discover --origin http://127.0.0.1:4180 --start / --owned-local --out updated.json --max-requests 24
node cli.mjs audit --graph updated.json --route guide.waymark --out audit.json
```

Audit never starts a browser or makes requests. It reports each old step as
matched, changed, or not-observed, with the exact expected/observed redirect
evidence. A missing edge is inconclusive, not proof of deletion, even in a
complete capture (failed/filtered links can be absent). When drift is detected
and both endpoints are observed, the report includes a shortest-route candidate
if one exists. Review it; use the separate `plan` command against the updated
graph to export it, then explicitly replay it if appropriate. Nothing is
automatically re-routed. Exit 0 means matched against this capture only; 2
means changed, inconclusive, or an error. No content fingerprint or proof of
live availability is implied.

Discovery no longer infers direct canonical GET provenance from redirect aliases;
conflicting observed link snapshots for a canonical page stop the capture.
Recoverable failed hrefs are memoized within a capture to avoid redundant GETs.
For both discover and replay, lower the per-run HTTP request budget with
`--max-requests N` (1–96); each redirect GET consumes that budget. This is a
network work bound, not a measurement of browser memory or elapsed time.

v0.8 also bounds accumulated eligible HTML body chunks (default 16 MiB, configurable via `--max-body-bytes`, hard configured maximum 96 MiB), and cumulative monotonic HTTP GET waiting (default 30,000 ms, configurable via `--max-network-ms`, maximum 480,000 ms). Failed/partial HTML consumes delivered chunk budget; rejected response headers/redirect bodies and OS/socket buffering are not counted. The byte limit is conservative body-work accounting, not a hard TCP traffic cap. Each GET deadline is clamped to the aggregate time remaining; event-loop scheduling and browser parsing can take longer. Discovery stops with `BODY_BUDGET` or `NETWORK_TIME_BUDGET` (bounded graph if at least one page observed); replay stops. If the saved route's exact GET cost plus the initial GET exceeds `--max-requests`, replay returns stopped with zero requests before starting Chromium. No automatic retries or fallback. Older strict v1 readers may reject the added diagnostic reason codes.

The fixture's archived guide path redirects twice. Waymark prefers a route
through `/docs` to `/guide` with **two GET hops**, rather than the archived
alias with three. This is a deterministic *hop cost*, not latency, runtime
performance, or a claim that two links are always faster.

### Navigation management studio (route evidence)

```sh
npm run workspace
```

Open **http://127.0.0.1:4175**. Save named graph-and-route presets locally (8 maximum; 1 MiB library including up to 40 history entries), flag for manual review, reload exact saved routes, and export to `.waymark`. Trace search animates actual settled Dijkstra nodes and successful edge relaxations from the same planner. The route map uses bounded Yen k-shortest loopless path enumeration (up to four eligible observed alternatives) with explicit per-document exclusion flags. Green means the selected route consists of recorded hops that passed configured checks in that capture; it is not a security guarantee. Red rejection counts contain only verified source path, reason and bounded count; unknown outcomes remain neutral. Graph v2 adds these redacted counts, v1 remains importable. Marked paths exclude all dependent href/redirect/source hops; saved presets retain manual flags. The illustrative graph contains synthetic rejected/unknown evidence, not actual malicious sites. No remote content or credentials are stored. Import the generated `map.json` graph, select
start and destination from verified paths, inspect the directed map and exact
redirect steps, then export a `route.waymark`. Import a prior route into the audit panel to compare capture evidence, select a suggested candidate explicitly, and export an audit report. The built-in example graph is
illustrative, not a measured crawl.

The workspace handles graph files in the browser only: no form/network import,
no remote automation endpoint, no actual page navigation. To replay the export,
use the CLI with the same explicit origin and `--owned-local` confirmation.

## Architecture

```mermaid
flowchart LR
  CLI["CLI: explicit owned origin"] --> Engine["Discovery / replay engine"]
  Engine --> Adapter["Browser adapter contract"]
  Adapter --> HTTP["Bounded loopback GET\nmanual redirect checks"]
  HTTP --> Browser["Offline fresh Chromium\nHTML parse only"]
  Browser --> Adapter
  Adapter --> Graph["Verified path + link graph"]
  Graph --> Search["Deterministic Dijkstra\nGET hop cost"]
  Search --> Route[".waymark v1 JSON"]
  Route --> Engine
  Graph --> UI["Local map workspace"]
  UI --> Route
```

There is a deliberate separation between the **network gate** and the
**browser parser**:

- One explicitly allowed canonical numeric loopback origin, with a high port.
  Paths use a conservative simple grammar, rejecting query strings, fragments,
  encodings, dot segments and common protected/action-like path names.
- Only a bounded manual Node HTTP GET can retrieve a target; no cookies, auth
  headers or automatic redirect following. Each redirect is checked before
  the next request. IPv6, hostname/DNS, HTTPS and remote origins are unsupported
  in this first local experiment.
- Chromium runs in a fresh offline context, JavaScript disabled, service
  workers blocked, downloads disabled. The permitted verified document is
  fulfilled internally from bounded retrieved HTML, with restrictive CSP;
  all other browser network requests are aborted, never continued.
- Fixed authored DOM extraction inspects eligible link hrefs and heuristic
  barrier signals. No scripts from route files, form values, document content,
  link labels, screenshots, browser credentials, cookies or history are returned
  or stored in artifacts. Rejected off-origin link strings are discarded.
- Replay starts fresh, verifies the start, checks each link exists in the
  current document, checks the exact expected redirect sequence before requesting each next target, then
  advances. There is no invisible fallback, challenge retry or credential path.

Protected-path and auth/CAPTCHA signals are conservative heuristics, **not a
complete detector** or guarantee that a GET has no side effects. Run only
against an explicitly owned, read-only fixture that contains no personal data,
secrets, account pages or mutable actions. Even GET requests can change a
server. An offline browser context is not a formally audited OS sandbox, and
an isolated machine/container remains recommended.

## The .waymark v1 file

A route is plain UTF-8 JSON. Every object and field is validated; unknown keys,
duplicate keys, invalid URLs, loops, discontinuity, oversized artifacts and
incorrect costs are rejected before any browser startup.

```json
{
  "schema": "waymark.route",
  "version": 1,
  "origin": "http://127.0.0.1:4180",
  "start": "/",
  "destination": "/guide",
  "steps": [
    {"from": "/", "href": "/docs", "to": "/docs", "redirects": [], "cost": 1},
    {"from": "/docs", "href": "/guide", "to": "/guide", "redirects": [], "cost": 1}
  ],
  "cost": 2
}
```

A graph stores its version, origin, verified nodes and observed directional
edges plus capture status/counters. A bounded or stopped graph is incomplete;
routes from it are supported only over verified edges. Link eligibility is
intentionally restricted; no representation of SPA interactions, menu clicks,
login, submit, pagination queries, or arbitrary site actions is attempted.

### Limits and failure behavior

| Budget | v0.8 |
| --- | ---: |
| Verified pages | 32 maximum (configurable lower) |
| Eligible links per page | 32 |
| Total observed edges | 1,024 |
| Total document GETs per run | 96 maximum (configurable lower) |
| Redirect hops per navigation | 3 |
| HTML bytes per document | 1 MiB |
| Aggregate eligible HTML body budget | 16 MiB default (96 MiB max) |
| Aggregate HTTP GET waiting | 30 s default (480 s max) |
| Artifact bytes | 2 MiB |
| Per-document GET deadline | 5 s |

CLI exit 0 means discovery completed or bounded (inspect graph diagnostics),
route planned, or every replay step verified. Exit 2 means malformed input,
unavailable path, stopped navigation or other failure. Failed replay reports
the last verified path and step count; nothing continues past the stop.
Artifact exports use exclusive creation and refuse to overwrite existing files.

## Test

```sh
npm test
```

The offline core suite verifies schema and deterministic weighted shortest
routes (seeded independent exhaustive oracles), loops, bounds, and replay
stops. Actual loopback HTTP tests exercise off-origin redirect rejection,
timeouts, response bounds and artifact safety. Actual Chromium tests cover
the fixture graph, redirects, authentication/challenge interruptions,
missing/changed links, no unsolicited script/network side effects, CLI
discovery/plan/replay, and the visual workspace's selection/export/mobile layout.

The existing [ZeroTrack analytics project](../ZEROTRACK.md) remains intact,
with its original Python entry point and CI. Waymark has a separate workflow.

## Resource-conscious engine roadmap: Blood Browser

The engine consumes an explicit adapter contract, not a specific browser:
`origin`, `requests`, `visit(href)` returning only validated path,
redirect sequence, bounded link paths, skip count and truncation signal,
plus `close()`. It is implemented and tested with Chromium.

Blood Browser is a possible future lightweight parser backend, **not installed,
executed, integrated or benchmarked here**. The adapter boundary lets us compare
a separately reviewed, pinned, disposable-isolated runtime on the same owned
synthetic fixture. It must accept only HTML already retrieved through the
common origin/size/deadline gate; no live outbound browser network, scripts,
forms, credential surfaces, or challenge/evasion behavior. An unverified
adapter protocol is not claimed compatible.

Upstream [security guidance](https://github.com/context-dot-dev/blood-browser/blob/main/SECURITY.md)
explicitly says its worker processes are **not security sandboxes** and control ports
can make requests to any address they can reach. Its [support matrix](https://github.com/context-dot-dev/blood-browser/blob/main/docs/SUPPORT.md)
still describes pre-alpha security/TLS and DevTools coverage gaps. The documented
HTTP HTML API accepts a URL and processes its page JavaScript; we have no verified
upstream contract guaranteeing offline, pre-retrieved HTML parsing plus disabled
scripts/no egress. Simply connecting the CDP or HTTP endpoint would not prove Waymark's
scope invariants. Do not use an unpinned binary or an environment containing secrets.

For a future resource experiment, run repeat trials on an isolated environment
with pinned versions, fixed site graph/route, cold and warm starts separated,
whole process-tree peak memory and elapsed time measured by a trustworthy
external monitor; verify identical graph/replay results before comparing.
No performance or memory-saving claim is made in v0.8.

## Browser extension and optional isolated runner

Package with `node extension/package.mjs /path/to/new-folder` from waymark; choose that folder as Load unpacked in Edge/Chrome. See [extension README](extension/README.md) for precise scope and permission instructions. The extension never automatically navigates external websites. Passive HTTPS inspection records no paths or text; local route guidance uses manual navigation with destination observation only, not redirect-chain verification. Each tab gets its own temporary session, cleared on close. The studio is browser-local; file export/import is the interoperability path. Actual toolbar user-gesture integration must be tested in the user's browser; automated Chromium loads the real package, exercises its guard, isolated session storage and exact DOM function on synthetic local fixture. No all-host permissions are added.

### Native local connection v0.8
The extension optionally requests nativeMessaging only on explicit owned-fixture job. [Native host setup](native/README.md) explains a current-user Windows registration pinned to the actual unpacked extension ID and one explicitly owned numeric-loopback origin. No HTTP listener or broad host permission. One bounded framed request per process; strict input/output schema and verified caller/installed origin. Capture/verify use a fresh Playwright Chromium offline parser and manual origin-gated HTTP, at most 16 pages/48 GETs/8 MiB body/10 s HTTP wait and a 45 s host job deadline (not a hard realtime guarantee). Two explicit simultaneous extension jobs maximum; browser tab navigation/removal, optional permission removal or Cancel disconnects the port. No scripts or arbitrary URLs accepted; no signed-in profile sharing. User chooses observed destinations, flags/excludes paths and saves local route files after capture. This is not malware verification or external site crawling. Actual Windows registration and real activeTab toolbar permission need manual testing.
