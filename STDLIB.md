# Standard-library architecture

ZeroTrack originated in the Package Killer hackathon track: build essential
analytics components from first principles.

| Concern | Approach |
| --- | --- |
| HTTP | Python `http.server`, local development only |
| Database | `sqlite3`, indexed site/time and account/session lookups |
| Authentication | `hashlib.scrypt`, salt, `secrets` opaque token, SHA-256 token digest |
| Pseudonyms | `hmac` with SHA-256 and site/day separation |
| Routing/validation | `urllib.parse`, strict bounded `json`, explicit ownership lookup |
| Scoring | `math`, hand-chosen Gaussian parameters in log space |
| Visualization | HTML/SVG strings with escaping and native browser JS |
| QA | `unittest`, `http.client`, temporary SQLite databases, CI |

No non-standard Python package is required at runtime. Zero external runtime
packages is a design choice, not proof of improved latency, security, GDPR
compliance or production readiness. The tracker is cookieless; owner login
uses a session cookie. Site/day pseudonyms are not anonymized data.

The system does not block bots or detect DDoS attacks. Classifier parameters are
heuristic and unvalidated. Any illustrative traffic/capacity figures must not be
interpreted as live infrastructure measurements. See [QA.md](QA.md).
