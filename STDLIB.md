# STDLIB.md — ZeroTrack Enterprise Analytics

ZeroTrack completely replaces heavy web analytics frameworks, data visualization libraries, and ML-based bot protection services, targeting the elimination of `express.js`, `chart.js`, and `scikit-learn`.

## 1. Package Killer Comparison Matrix

| Feature | The Bloated Standard | ZeroTrack (Pure Python) | 
| :--- | :--- | :--- | 
| **Web Server** | FastAPI / Express.js (~50MB+) | Python `http.server` (0 MB) |
| **Tracking Script** | Google Analytics / PostHog (~45KB) | Vanilla JS `navigator.sendBeacon` (<1KB) |
| **Data Visualization** | `Chart.js` / `Recharts` (~200KB+) | Pure Python SVG Chart Engine (Generates raw XML & CSS animations) |
| **Bot Detection** | Cloudflare / `scikit-learn` | Scratch-built Gaussian Naive Bayes Classifier using pure `math` |
| **Privacy Hashing** | `bcrypt` / `crypto` packages | Python `hashlib` (SHA-256 with daily rolling salts) |

## 2. Standard Library Modules Utilized

*   **`http.server` & `urllib.parse`**: Handles CORS preflight requests, serves the sub-1KB JavaScript beacon, and processes JSON payloads from incoming traffic.
*   **`math`**: Powers a custom Gaussian Naive Bayes Machine Learning algorithm. It calculates probability density functions for page load times and DOM interaction velocities to flag bot traffic in real-time.
*   **`sqlite3`**: Powers the cookieless analytics backend. Uses indexing to rapidly aggregate timeseries data for the dashboard.
*   **`hashlib`**: Generates rolling daily SHA-256 hashes of IP addresses and User-Agents to guarantee GDPR compliance without storing PII.
*   **Custom SVG Engine**: Completely replaces frontend charting libraries by calculating coordinate math, scaling maximum values, generating dynamic CSS `<linearGradient>`, and injecting `<polyline>` tags directly into the HTML response.