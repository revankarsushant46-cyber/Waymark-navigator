"""
ZeroTrack Analytics — standard-library analytics prototype.
Server-side account ownership, SQLite persistence, heuristic scoring and SVG charts.
"""

import sqlite3
import json
import hashlib
import time
import random
import math
import uuid
import os
import secrets
from http.cookies import SimpleCookie, CookieError
from zt_security import (COOKIE_NAME, SESSION_LIFETIME, normalize_origin, normalize_email,
                         make_password, verify_password, session_digest, pseudonym)
from html import escape
from datetime import datetime, timedelta
from http.server import HTTPServer, ThreadingHTTPServer, BaseHTTPRequestHandler
from contextlib import contextmanager
from threading import BoundedSemaphore
from urllib.parse import urlparse, parse_qs, urlencode

DB_FILE = os.environ.get("ZT_DATABASE", "analytics.db")
PUBLIC_ORIGIN = os.environ.get("ZT_PUBLIC_ORIGIN")
DB_TIMEOUT = 3.0

# ==========================================
# 1. MACHINE LEARNING ENGINE (Naive Bayes)
# ==========================================

class BotDetector:
    def __init__(self):
        self.models = {
            'human': {'load_time': [1200.0, 500.0**2], 'interactions': [12.0, 8.0**2]},
            'bot': {'load_time': [45.0, 20.0**2], 'interactions': [0.0, 0.5**2]}
        }
        self.priors = {'human': 0.85, 'bot': 0.15}

    def _gaussian_pdf(self, x, mean, var):
        var = max(var, 1e-6)
        coeff = 1.0 / math.sqrt(2.0 * math.pi * var)
        return coeff * math.exp(-((x - mean) ** 2) / (2.0 * var))

    def predict_bot_probability(self, load_time, interactions):
        # Compute log-likelihoods to avoid raw-density underflow at large inputs.
        def score(label):
            total = math.log(self.priors[label])
            for feature, value in (("load_time", load_time), ("interactions", interactions)):
                if value is None:
                    continue
                mean, var = self.models[label][feature]
                total += -0.5 * (math.log(2 * math.pi * var) + (value - mean) ** 2 / var)
            return total
        diff = score("human") - score("bot")
        if diff >= 0:
            exp = math.exp(-diff)
            return exp / (1 + exp)
        return 1 / (1 + math.exp(diff))


detector = BotDetector()

# ==========================================
# 2. DATABASE & AUTO-SEEDER
# ==========================================

@contextmanager
def connect_db():
    conn = sqlite3.connect(DB_FILE, timeout=DB_TIMEOUT)
    try:
        conn.execute("PRAGMA foreign_keys=ON")
        with conn:
            yield conn
    finally:
        conn.close()


def init_db():
    with connect_db() as conn:
        # Readers can hold a consistent snapshot while bounded writers progress.
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, name TEXT)")
        conn.execute("CREATE TABLE IF NOT EXISTS sites (id TEXT PRIMARY KEY, account_id TEXT, domain TEXT)")
        # Preserve pre-authentication records, but never grant implicit ownership.
        existing = {row[1] for row in conn.execute("PRAGMA table_info(sites)")}
        for name, ddl in (("mode", "TEXT NOT NULL DEFAULT 'legacy'"), ("origin", "TEXT"), ("pseudonym_key", "TEXT")):
            if name not in existing:
                conn.execute(f"ALTER TABLE sites ADD COLUMN {name} {ddl}")
        conn.execute("""CREATE TABLE IF NOT EXISTS credentials (
            account_id TEXT PRIMARY KEY REFERENCES accounts(id),
            email TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, digest TEXT NOT NULL
        )""")
        conn.execute("""CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES credentials(account_id),
            expires_at INTEGER NOT NULL
        )""")
        conn.execute("CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at)")
        conn.execute("CREATE INDEX IF NOT EXISTS sites_owner ON sites(account_id)")
        conn.execute("""
            CREATE TABLE IF NOT EXISTS pageviews (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp INTEGER NOT NULL,
                site_id TEXT NOT NULL,
                path TEXT NOT NULL,
                device_type TEXT,
                os_type TEXT,
                utm_source TEXT,
                load_time INTEGER,
                interactions INTEGER,
                bot_prob REAL,
                duration TEXT,
                session_hash TEXT NOT NULL
            )
        """)
        conn.execute("CREATE INDEX IF NOT EXISTS pageviews_site_time ON pageviews(site_id, timestamp)")


def auto_seed_traffic(site_id, conn=None):
    if conn is None:
        with connect_db() as own:
            return auto_seed_traffic(site_id, own)
    # Synthetic data is inserted only into explicitly marked demo sites.
    if conn.execute("SELECT mode FROM sites WHERE id=?", (site_id,)).fetchone() != ("demo",):
        raise ValueError("Demo site required")
    # 1. Seed regular traffic
    for days_ago in range(30):
        base_ts = int(time.time()) - (days_ago * 86400)
        views = random.randint(50, 200) + int(((30 - days_ago) * 1.8) ** 2)
        
        for _ in range(views):
            ts = base_ts - random.randint(0, 80000)
            path = random.choice(["/", "/pricing", "/docs", "/features", "/api/v1"])
            ua = random.choice(["Windows", "macOS", "iOS", "Android", "Linux"])
            device = "Mobile" if ua in ["iOS", "Android"] else "Desktop"
            utm = random.choice(["Direct", "Direct", "Twitter", "Google", "Newsletter"])
            
            load_time = random.randint(400, 2500)
            interactions = random.randint(2, 35)
            
            bot_prob = detector.predict_bot_probability(load_time, interactions)
            raw_hash = f"{random.random()}-{ts}".encode('utf-8')
            session = hashlib.sha256(raw_hash).hexdigest()[:8]
            duration = f"{random.randint(0, 5)}m {random.randint(10, 59)}s"
            
            conn.execute(
                "INSERT INTO pageviews (timestamp, site_id, path, device_type, os_type, utm_source, load_time, interactions, bot_prob, duration, session_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (ts, site_id, path, device, f"Browser · {ua}", utm, load_time, interactions, bot_prob, duration, session)
            )

    # 2. Force 2 malicious bots right now so they appear instantly on the dashboard feed
    for i in range(2):
        ts = int(time.time()) - random.randint(5, 30)
        session = hashlib.sha256(f"bot-{i}-{ts}".encode('utf-8')).hexdigest()[:8]
        conn.execute(
            "INSERT INTO pageviews (timestamp, site_id, path, device_type, os_type, utm_source, load_time, interactions, bot_prob, duration, session_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (ts, site_id, "/wp-admin/login", "Desktop", "HeadlessChrome", "Botnet", random.randint(10, 50), 0, 0.99, "0m 0s", session)
        )

# ==========================================
# 3. SVG ENGINE & CSS
# ==========================================

def generate_dark_svg_chart(data_points, width=800, height=250):
    if not data_points: return ""
    max_val = max(data_points.values()) or 1
    days = list(data_points.keys())
    pad_x, pad_y = 10, 20
    graph_w = width - (pad_x * 2)
    graph_h = height - (pad_y * 2)
    dx = graph_w / max(1, len(days) - 1)
    
    points = []
    area_points = [f"{pad_x},{pad_y + graph_h}"]
    for i, day in enumerate(days):
        val = data_points[day]
        x = pad_x + (i * dx)
        y = pad_y + graph_h - ((val / max_val) * graph_h)
        points.append(f"{x:.1f},{y:.1f}")
        area_points.append(f"{x:.1f},{y:.1f}")
    area_points.append(f"{pad_x + graph_w:.1f},{pad_y + graph_h}")
    
    polyline = f'<polyline fill="none" stroke="#00a5ff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="{" ".join(points)}" />'
    gradient = """<defs><linearGradient id="chartGrad" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" style="stop-color:#00a5ff;stop-opacity:0.3" /><stop offset="100%" style="stop-color:#00a5ff;stop-opacity:0.0" /></linearGradient></defs>"""
    polygon = f'<polygon fill="url(#chartGrad)" points="{" ".join(area_points)}" />'
    
    labels = ""
    step = max(1, len(days) // 5)
    for i in range(0, len(days), step):
        x = pad_x + (i * dx)
        short_day = datetime.strptime(days[i], '%Y-%m-%d').strftime('%b %d')
        labels += f'<text x="{x}" y="{height - 2}" fill="#64748b" font-size="12" text-anchor="middle">{short_day}</text>'

    return f'<div class="chart-container"><svg viewBox="0 0 {width} {height}" style="width: 100%; height: auto; display: block; overflow: visible;">{gradient}{polygon}{polyline}{labels}</svg></div>'

CSS_SHARED = """
body { font-family: -apple-system, sans-serif; background: #0b101a; color: white; margin: 0; padding: 0; scroll-behavior: smooth; }
.nav { display: flex; justify-content: space-between; padding: 1.5rem 3rem; align-items: center; border-bottom: 1px solid #1e293b; background: #0b101a; position: sticky; top: 0; z-index: 100; }
.nav-logo { font-size: 1.2rem; font-weight: bold; text-decoration: none; color: white; display: flex; align-items: center; gap: 8px; }
.nav-logo span { color: #00a5ff; font-size: 1.5rem; }
.btn-blue { background: #00a5ff; color: white; border: none; padding: 12px 24px; border-radius: 6px; font-weight: 600; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; justify-content: center; }
.btn-blue:hover { background: #008ecc; }
.btn-dark { background: #1e293b; color: white; border: 1px solid #334155; padding: 12px 24px; border-radius: 6px; font-weight: 600; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; justify-content: center; transition: 0.2s; }
.btn-dark:hover { background: #334155; }
.loader { border: 3px solid rgba(255,255,255,0.1); border-top: 3px solid #fff; border-radius: 50%; width: 24px; height: 24px; animation: spin 1s linear infinite; display: none; margin: 0 auto; }
@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
"""

# ==========================================
# 4. HTML TEMPLATES (Frontend)
# ==========================================

LANDING_HTML = f"""<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>ZeroTrack | Analytics</title><style>{CSS_SHARED}
.hero {{ padding: 6rem 3rem; max-width: 800px; margin: 0 auto; text-align: left; }}
.title {{ font-size: 4.5rem; font-weight: 800; line-height: 1.1; margin: 0 0 1.5rem 0; letter-spacing: -1px; }}
.title .highlight {{ color: #00a5ff; }}
.subtitle {{ color: #94a3b8; font-size: 1.25rem; line-height: 1.6; margin-bottom: 3rem; max-width: 650px; }}
.script-box {{ position: relative; background: #111827; border: 1px solid #1f2937; padding: 1.5rem; border-radius: 12px; font-family: monospace; color: #a1a1aa; margin-top: 4rem; }}
.blurred-text {{ filter: blur(4px); opacity: 0.6; user-select: none; }}
.reveal-btn {{ position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); background: #10b981; color: white; border: none; padding: 10px 20px; border-radius: 6px; font-weight: bold; cursor: pointer; }}
.mockup-window {{ max-width: 1000px; margin: 4rem auto 0; background: #0b101a; border: 1px solid #1f2937; border-radius: 12px; padding: 2rem; box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.5); pointer-events: none; user-select: none; }}
.mock-card {{ background: #111827; border: 1px solid #1f2937; border-radius: 12px; padding: 1.5rem; }}
footer {{ background: #070b12; padding: 5rem 3rem 2rem 3rem; text-align: left; color: #64748b; border-top: 1px solid #1e293b; margin-top: 4rem; }}
.footer-grid {{ display: flex; justify-content: space-between; max-width: 1000px; margin: 0 auto; flex-wrap: wrap; gap: 2rem; }}
.footer-col h4 {{ color: white; margin-bottom: 1.5rem; margin-top: 0; }}
.footer-col a {{ color: #94a3b8; text-decoration: none; display: block; margin-bottom: 0.8rem; font-size: 0.95rem; transition: 0.2s; }}
.footer-col a:hover {{ color: white; }}
</style></head><body>
    <div class="nav"><a href="/" class="nav-logo"><span>@</span> ZeroTrack</a>
    <div id="auth-container"><a href="/auth" style="color: white; text-decoration: none; font-weight: 600;">Login / Sign up</a></div></div>
    
    <div class="hero">
        <h1 class="title">Analytics without the<br><span class="highlight">baggage.</span></h1>
        <p class="subtitle">Explore cookieless analytics with lightweight, heuristic bot scoring and separately labeled demo data.</p>
        <div style="display: flex; gap: 1rem;">
            <a href="#" onclick="handleStartNow(event)" class="btn-blue" style="font-size: 1.1rem;">Start Now &rarr;</a>
            <a href="#preview-section" class="btn-dark" style="font-size: 1.1rem;">▶ See how it works</a>
        </div>
        <div class="script-box"><div class="blurred-text">&lt;script src="YOUR_COLLECTOR/track.js" data-site="your_site_id"&gt;&lt;/script&gt;<br><br>// Instantly deploy cookieless tracking.</div>
        <button class="reveal-btn" onclick="handleStartNow(event)">Reveal Script</button></div>
    </div>

    <div id="preview-section" style="padding: 4rem 2rem; background: #0f172a; text-align: center; border-top: 1px solid #1e293b;">
        <h2 style="font-size: 2.5rem; margin-bottom: 1rem;">Beautiful, actionable insights.</h2>
        <p style="color: #94a3b8; margin-bottom: 3rem;">Illustrative demo, not actual traffic. Charts are rendered without external charting libraries.</p>
        <div class="mockup-window">
            <div style="display:flex; justify-content:space-between; margin-bottom: 2rem;">
                <div style="background: #111827; padding: 8px 16px; border-radius: 8px; border: 1px solid #1f2937; font-weight: bold; display: flex; align-items: center; gap: 8px;">
                    <div style="width:8px;height:8px;background:#10b981;border-radius:50%; box-shadow: 0 0 8px #10b981;"></div> acme.com
                </div>
            </div>
            <div style="display: grid; grid-template-columns: 2fr 1fr; gap: 1.5rem; text-align:left;">
                <div>
                    <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 1.5rem; margin-bottom: 1.5rem;">
                        <div class="mock-card"><div style="color: #64748b; font-size: 0.85rem; margin-bottom: 0.5rem;">Daily visitor IDs</div><div style="font-size: 2rem; font-weight: 700;">24,891</div></div>
                        <div class="mock-card"><div style="color: #64748b; font-size: 0.85rem; margin-bottom: 0.5rem;">Page views</div><div style="font-size: 2rem; font-weight: 700;">68,204</div></div>
                        <div class="mock-card"><div style="color: #64748b; font-size: 0.85rem; margin-bottom: 0.5rem;">Avg. Load Time</div><div style="font-size: 2rem; font-weight: 700;">342 ms</div></div>
                    </div>
                    <div class="mock-card" style="height: 200px; position: relative; overflow: hidden;">
                        <svg viewBox="0 0 800 200" style="width: 100%; height: 100%;">
                            <defs><linearGradient id="mGrad" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" style="stop-color:#00a5ff;stop-opacity:0.3" /><stop offset="100%" style="stop-color:#00a5ff;stop-opacity:0.0" /></linearGradient></defs>
                            <polygon fill="url(#mGrad)" points="10,180 10,150 150,120 300,140 450,90 600,100 790,50 790,180" />
                            <polyline fill="none" stroke="#00a5ff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="10,150 150,120 300,140 450,90 600,100 790,50" />
                        </svg>
                    </div>
                </div>
                <div style="display: flex; flex-direction: column; gap: 1.5rem;">
                    <div class="mock-card"><h3 style="margin-top:0;">Estimated active visitors <span style="color:#10b981; float:right;">((•)) DEMO</span></h3><h2 style="font-size: 2.5rem; margin: 0;">38</h2><span style="color:#64748b;">illustration</span></div>
                    <div class="mock-card" style="flex-grow: 1;"><h3 style="margin-top:0;">Top Sources</h3>
                        <div style="display:flex; justify-content:space-between; padding: 10px 0; border-bottom: 1px solid #1f2937;"><span style="color:#cbd5e1;">Twitter</span><b>1,402</b></div>
                        <div style="display:flex; justify-content:space-between; padding: 10px 0; border-bottom: 1px solid #1f2937;"><span style="color:#cbd5e1;">Direct</span><b>844</b></div>
                    </div>
                </div>
            </div>
        </div>
        
        <div style="margin-top: 8rem;">
            <h2 style="font-size: 3.5rem; font-weight: 900; line-height: 1.1; margin-bottom: 1.5rem; background: linear-gradient(to right, #f43f5e, #fbbf24); -webkit-background-clip: text; color: transparent;">Transparent heuristic scoring.</h2>
            <p style="color: #94a3b8; font-size: 1.25rem; max-width: 650px; margin: 0 auto;">ZeroTrack compares interaction counts and available navigation timing with hand-selected Gaussian distributions to flag likely bots. Scores are illustrative, not validated detection or blocking.</p>
        </div>
    </div>
    
    <footer>
        <div class="footer-grid">
            <div class="footer-col" style="max-width: 250px;">
                <div class="nav-logo" style="margin-bottom: 1rem;"><span>@</span> ZeroTrack</div>
                <p style="color: #64748b; line-height: 1.6;">Zero-dependency analytics built from the ground up for the modern web.</p>
            </div>
            <div class="footer-col">
                <h4>Contact Us</h4>
                <a href="#">hello@zerotrack.io</a>
                <a href="#">support@zerotrack.io</a>
                <a href="#">demo@zerotrack.io</a>
            </div>
            <div class="footer-col">
                <h4>Social Links</h4>
                <a href="#">Twitter / X</a>
                <a href="#">GitHub Repo</a>
                <a href="#">LinkedIn</a>
            </div>
        </div>
        <div style="max-width: 1000px; margin: 4rem auto 0; text-align: center; font-size: 0.85rem; border-top: 1px solid #1e293b; padding-top: 2rem;">
            &copy; 2026 Hackathon Raptors. Zero Dependencies Hackathon Submission.
        </div>
    </footer>
    
    <script>
        function handleStartNow(e) {{ e.preventDefault(); window.location.href = '/onboarding'; }}
        fetch('/api/sites').then(response => {{
            if(!response.ok) return;
            const container = document.getElementById('auth-container');
            const link = document.createElement('a'); link.href = '/sites'; link.textContent = 'My sites'; link.className = 'btn-dark';
            container.replaceChildren(link);
        }}).catch(() => {{}});
    </script>
</body></html>"""

AUTH_HTML = f"""<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>ZeroTrack | Auth</title><style>{CSS_SHARED}
.auth-box {{ background: #111827; padding: 2.5rem; border-radius: 12px; border: 1px solid #1f2937; width: 100%; max-width: 400px; margin: 10vh auto; }}
.tabs {{ display: flex; margin-bottom: 2rem; border-bottom: 1px solid #334155; }}
.tab {{ flex: 1; text-align: center; padding: 10px; cursor: pointer; color: #94a3b8; font-weight: bold; border-bottom: 2px solid transparent; }}
.tab.active {{ color: white; border-bottom: 2px solid #00a5ff; }}
input {{ width: 100%; padding: 12px; background: #1f2937; border: 1px solid #374151; border-radius: 6px; color: white; margin-bottom: 1rem; box-sizing: border-box; }}
.link {{ color: #00a5ff; text-decoration: none; cursor: pointer; font-size: 0.9rem; }}
</style></head><body>
    <div class="nav"><a href="/" class="nav-logo"><span>@</span> ZeroTrack</a></div>
    <div class="auth-box">
        <div class="tabs"><div class="tab active" id="tab-login" onclick="setMode('login')">Login</div><div class="tab" id="tab-signup" onclick="setMode('signup')">Sign Up</div></div>
        <input type="email" id="email" placeholder="name@company.com">
        <input type="password" id="password" placeholder="Password (12–128 characters)">
        <input type="password" id="confirm" placeholder="Confirm Password" style="display: none;">
        <button class="btn-blue" style="width:100%" onclick="processAuth()"><span id="btnText">Sign In</span><div class="loader" id="loader"></div></button>
        <div style="text-align: center; margin-bottom: 1rem;" id="toggle-text"><span style="color: #94a3b8; font-size: 0.9rem;">New user?</span> <a class="link" onclick="setMode('signup')">Create an account</a></div>
    </div>
    <script>
        let authMode = 'login';
        function setMode(mode) {{
            authMode = mode;
            document.getElementById('tab-login').className = mode === 'login' ? 'tab active' : 'tab';
            document.getElementById('tab-signup').className = mode === 'signup' ? 'tab active' : 'tab';
            document.getElementById('confirm').style.display = mode === 'signup' ? 'block' : 'none';
            document.getElementById('btnText').innerText = mode === 'signup' ? 'Create Account' : 'Sign In';
            document.getElementById('toggle-text').innerHTML = mode === 'signup' ? '<span style="color: #94a3b8; font-size: 0.9rem;">Already have an account?</span> <a class="link" onclick="setMode(\\'login\\')">Sign in</a>' : '<span style="color: #94a3b8; font-size: 0.9rem;">New user?</span> <a class="link" onclick="setMode(\\'signup\\')">Create an account</a>';
        }}
        async function processAuth() {{
            const email = document.getElementById('email').value;
            const password = document.getElementById('password').value;
            if(!email || password.length < 12) return alert('Enter email and a password of at least 12 characters.');
            if(authMode === 'signup' && password !== document.getElementById('confirm').value) return alert('Passwords differ.');
            const button = document.querySelector('.auth-box button'); button.disabled = true;
            try {{
                const res = await fetch('/api/' + authMode, {{method:'POST', headers:{{'Content-Type':'application/json'}}, body:JSON.stringify({{email,password}})}});
                if(!res.ok) throw new Error(authMode === 'login' ? 'Unable to sign in. Check your credentials.' : 'Unable to create account.');
                window.location.href = '/sites';
            }} catch(error) {{ alert(error.message); }} finally {{ button.disabled = false; }}
        }}
    </script>
</body></html>"""

ONBOARDING_HTML = f"""<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Setup ZeroTrack</title><style>{CSS_SHARED}
.box {{ background: #111827; padding: 3rem; border-radius: 12px; border: 1px solid #1f2937; width: 100%; max-width: 500px; margin: 10vh auto; box-shadow: 0 10px 25px rgba(0,0,0,0.5); }}
input {{ width: 100%; padding: 12px; background: #1f2937; border: 1px solid #374151; border-radius: 6px; color: white; margin-bottom: 1.5rem; box-sizing: border-box; }}
#step2 {{ display: none; }}
.code-block {{ background: #0b101a; border: 1px solid #1f2937; padding: 1rem; border-radius: 6px; font-family: monospace; color: #10b981; margin-bottom: 1.5rem; word-break: break-all; }}
</style></head><body>
    <div class="nav">
        <a href="/" class="nav-logo"><span>@</span> ZeroTrack</a>
        <button onclick="logout()" style="background: transparent; color: #ef4444; border: none; font-weight: bold; cursor: pointer;">Logout</button>
    </div>
    <div class="box" id="step1">
        <h2 style="margin-top:0;">Add your website</h2>
        <p style="color:#94a3b8;">Add an exact website origin (scheme, host and optional port), or create an isolated fictional demo.</p>
        <input type="text" id="domain" placeholder="https://example.test">
        <label style="display:block;margin-bottom:1rem;color:#94a3b8;"><input type="checkbox" id="demo" style="width:auto;margin:0 8px 0 0;"> Create synthetic demo instead of live collection</label>
        <button class="btn-blue" style="width:100%" id="submitBtn" onclick="generateScript()">Generate Script &rarr;</button>
        <div id="loadingWrap" style="display:none; text-align:center; margin-top:1rem;"><div class="loader" style="display:block;"></div><p style="color: #00a5ff; font-size: 0.9rem;">Provisioning analytics backend...</p></div>
    </div>
    
    <div class="box" id="step2">
        <h2 style="margin-top:0; color:#10b981;">Ready to track!</h2>
        <p style="color:#94a3b8; margin-bottom: 1rem;">Installation guide for <span id="displayDomain" style="color:white; font-weight:bold;"></span>.</p>
        
        <div class="code-block" id="scriptOutput"></div>
        
        <ol style="color: #94a3b8; text-align: left; background: #0b101a; padding: 1.5rem 1.5rem 1.5rem 2.5rem; border-radius: 8px; border: 1px solid #1f2937; margin-bottom: 2rem;">
            <li style="margin-bottom: 0.5rem;">Copy the snippet above.</li>
            <li style="margin-bottom: 0.5rem;">Open your website's main HTML file.</li>
            <li>Paste it exactly before the closing <code>&lt;/head&gt;</code> tag.</li>
        </ol>
        
        <p id="modeNotice" style="color:#94a3b8; font-size: 0.85rem; text-align:center;"></p>
        <button class="btn-blue" style="width:100%" id="dashBtn">Open Dashboard</button>
    </div>
    
    <script>
        async function logout() {{ const res = await fetch('/api/logout', {{method:'POST',headers:{{'Content-Type':'application/json'}},body:'{{}}'}}); if(res.ok) window.location.href='/'; }}
        async function generateScript() {{
            const origin = document.getElementById('domain').value;
            const demo = document.getElementById('demo').checked;
            const button = document.getElementById('submitBtn'); button.disabled = true;
            try {{
                const res = await fetch('/api/register', {{method:'POST',headers:{{'Content-Type':'application/json'}},body:JSON.stringify({{origin, demo}})}});
                if(!res.ok) throw new Error('Unable to add site. Enter a valid origin.');
                const data = await res.json();
                document.getElementById('step1').style.display='none';
                document.getElementById('step2').style.display='block';
                document.getElementById('displayDomain').textContent = data.origin;
                document.getElementById('scriptOutput').textContent = demo ? 'Demo — collection disabled' : '<script src="' + data.script_url + '" data-site="' + data.site_id + '"><\\/script>';
                document.getElementById('modeNotice').textContent = demo ? 'Synthetic traffic only. No live collection.' : 'Starts empty. Events accepted only from this configured origin.';
                document.getElementById('dashBtn').onclick = () => window.location.href = '/dashboard?site=' + encodeURIComponent(data.site_id);
            }} catch(error) {{ alert(error.message); }} finally {{button.disabled=false;}}
        }}
    </script>
</body></html>"""

def get_dashboard_html(site_id, days_filter=30):
    with connect_db() as conn:
        conn.execute("BEGIN")
        cur = conn.cursor()
        cur.execute("SELECT domain, mode FROM sites WHERE id=?", (site_id,))
        row = cur.fetchone()
        domain = escape(row[0] if row else "unknown.com")
        mode_label = "Synthetic demo" if row and row[1] == "demo" else "Live collection"
        
        # Use one snapshot and local-calendar boundaries for the selected range.
        # The chart's day buckets and its summary cards must cover the same rows.
        now = int(time.time())
        today = datetime.fromtimestamp(now)
        first_day = today.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(days=days_filter - 1)
        cutoff_time = int(first_day.timestamp())
        
        cur.execute("SELECT COUNT(*), COUNT(DISTINCT session_hash) FROM pageviews WHERE site_id=? AND timestamp BETWEEN ? AND ? AND bot_prob < 0.8", (site_id, cutoff_time, now))
        total_views, unique_visitors = cur.fetchone()
        
        cur.execute("SELECT COUNT(*) FROM pageviews WHERE site_id=? AND timestamp BETWEEN ? AND ? AND bot_prob >= 0.8", (site_id, cutoff_time, now))
        bot_blocks = cur.fetchone()[0]
        
        cur.execute("SELECT AVG(load_time) FROM pageviews WHERE site_id=? AND timestamp BETWEEN ? AND ? AND bot_prob < 0.8", (site_id, cutoff_time, now))
        avg_load = cur.fetchone()[0]
        avg_load_str = f"{int(avg_load)} ms" if avg_load is not None else "N/A"
        
        five_min_ago = now - 300
        
        # 1. Exclude likely bot events from this illustrative count
        cur.execute("SELECT COUNT(DISTINCT session_hash) FROM pageviews WHERE site_id=? AND timestamp BETWEEN ? AND ? AND bot_prob < 0.8", (site_id, five_min_ago, now))
        human_active_now = cur.fetchone()[0]
        
        # 2. Count recent pseudonyms, not network connections
        cur.execute("SELECT COUNT(DISTINCT session_hash) FROM pageviews WHERE site_id=? AND timestamp BETWEEN ? AND ?", (site_id, five_min_ago, now))
        total_connections = cur.fetchone()[0]
        
        max_capacity = 500 # Illustrative activity threshold, not actual infrastructure capacity
        usage_pct = min(100, (total_connections / max_capacity) * 100)
        
        if usage_pct < 70:
            bar_color, alert_color, alert_text = "#10b981", "#10b981", "Illustrative activity below threshold; not a server-health measurement."
        elif usage_pct < 95:
            bar_color, alert_color, alert_text = "#f59e0b", "#f59e0b", "Illustrative activity near threshold."
        else:
            bar_color, alert_color, alert_text = "#ef4444", "#ef4444", "Illustrative activity above threshold; no DDoS determination."
        
        server_ui = f"""
        <div class="card" style="margin-bottom: 1.5rem; background: rgba(30, 41, 59, 0.5); border-color: {alert_color}40;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem;">
                <h4 style="margin: 0; color: white;">Illustrative activity vs reference threshold</h4>
                <span style="font-size: 0.85rem; color: #94a3b8; font-weight:bold;">{total_connections} / {max_capacity} Visitor IDs</span>
            </div>
            <div style="width: 100%; background: #0f172a; height: 8px; border-radius: 4px; overflow: hidden; margin-bottom: 0.5rem;">
                <div style="width: {usage_pct}%; background: {bar_color}; height: 100%; transition: 0.5s;"></div>
            </div>
            <div style="font-size: 0.8rem; color: {alert_color};">● {alert_text}</div>
        </div>"""
        
        chart_data = {(today - timedelta(days=i)).strftime('%Y-%m-%d'): 0 for i in range(days_filter-1, -1, -1)}
        cur.execute("SELECT date(timestamp, 'unixepoch', 'localtime'), COUNT(*) FROM pageviews WHERE site_id=? AND timestamp BETWEEN ? AND ? AND bot_prob < 0.8 GROUP BY 1", (site_id, cutoff_time, now))
        for date_str, count in cur.fetchall():
            if date_str in chart_data: chart_data[date_str] = count
                
        # Get latest 6 visitors in the selected calendar window, including bots
        cur.execute("SELECT session_hash, os_type, path, duration, timestamp, bot_prob FROM pageviews WHERE site_id=? AND timestamp BETWEEN ? AND ? ORDER BY timestamp DESC LIMIT 6", (site_id, cutoff_time, now))
        recent_visitors = cur.fetchall()

    svg_chart = generate_dark_svg_chart(chart_data)
    
    recent_rows = ""
    for v in recent_visitors:
        is_bot = v[5] >= 0.8
        status = "<span class='status-badge' style='color:#ef4444; background: rgba(239, 68, 68, 0.1); border-color: rgba(239, 68, 68, 0.2);'>Likely bot</span>" if is_bot else "<span class='status-badge'>Likely human</span>"
        time_str = datetime.fromtimestamp(v[4]).strftime('%H:%M:%S')
        recent_rows += f"<tr><td style='color:#cbd5e1; font-family:monospace;'>{escape(str(v[0]))}</td><td style='color:#94a3b8;'>{escape(str(v[1]))}</td><td>{escape(str(v[2]))}</td><td>{escape(str(v[3]))}</td><td style='color:#64748b;'>{time_str}</td><td>{status}</td></tr>"
    
    btn_7 = 'class="toggle-btn active"' if days_filter == 7 else 'class="toggle-btn"'
    btn_30 = 'class="toggle-btn active"' if days_filter == 30 else 'class="toggle-btn"'

    site_query = urlencode({'site': site_id})
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>{domain} | Dashboard</title><style>
    body {{ font-family: -apple-system, sans-serif; background: #0b101a; color: white; margin: 0; padding: 2rem; }}
    .header {{ display: flex; justify-content: space-between; align-items: center; margin-bottom: 2rem; }}
    .site-selector {{ background: #111827; border: 1px solid #1f2937; padding: 8px 16px; border-radius: 8px; font-weight: bold; display: flex; align-items: center; gap: 8px; }}
    .dot {{ width: 8px; height: 8px; background: #10b981; border-radius: 50%; box-shadow: 0 0 8px #10b981; }}
    .layout {{ display: grid; grid-template-columns: 2fr 1fr; gap: 1.5rem; }}
    .card {{ background: #111827; border: 1px solid #1f2937; border-radius: 12px; padding: 1.5rem; }}
    .grid-3 {{ display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 1.5rem; margin-bottom: 1.5rem; }}
    .metric-title {{ color: #64748b; font-size: 0.85rem; font-weight: 500; margin-bottom: 0.5rem; }}
    .metric-val {{ font-size: 2rem; font-weight: 700; }}
    .toggle-btn {{ background: transparent; color: #64748b; border: 1px solid #334155; padding: 6px 12px; border-radius: 6px; cursor: pointer; transition: 0.2s; }}
    .toggle-btn.active {{ background: #00a5ff; color: white; border-color: #00a5ff; font-weight: bold; }}
    table {{ width: 100%; border-collapse: collapse; margin-top: 1rem; }}
    th {{ text-align: left; padding-bottom: 12px; color: #64748b; font-size: 0.75rem; border-bottom: 1px solid #1f2937; }}
    td {{ padding: 16px 0; border-bottom: 1px solid #1f2937; font-size: 0.9rem; }}
    .status-badge {{ background: rgba(16, 185, 129, 0.1); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.2); padding: 4px 10px; border-radius: 12px; font-size: 0.75rem; white-space: nowrap; }}
    .chart-container {{ overflow: hidden; animation: slideReveal 1.2s cubic-bezier(0.16, 1, 0.3, 1) forwards; clip-path: inset(0 100% 0 0); }}
    @keyframes slideReveal {{ to {{ clip-path: inset(0 0 0 0); }} }}
    </style></head><body>
    <div class="header">
        <div class="site-selector"><div class="dot"></div> {domain} <span style="color:#94a3b8;font-size:.8rem;">{mode_label}</span></div>
        <div style="display: flex; gap: 1rem; align-items: center;">
            <a class="toggle-btn" href="/sites">My sites</a>
            <div>
                <button {btn_7} onclick="window.location.href='/dashboard?{site_query}&amp;days=7'">7 days</button>
                <button {btn_30} onclick="window.location.href='/dashboard?{site_query}&amp;days=30'">30 days</button>
            </div>
            <button onclick="fetch('/api/logout', {{method:'POST',headers:{{'Content-Type':'application/json'}},body:'{{}}'}}).then(r=>{{if(r.ok)window.location.href='/'}})" style="background: transparent; color: #ef4444; border: none; font-weight: bold; cursor: pointer; margin-left: 1rem;">Logout</button>
        </div>
    </div>
    <div class="layout">
        <div>
            {server_ui}
            <div class="grid-3">
                <div class="card"><div class="metric-title">Daily visitor IDs</div><div class="metric-val">{(unique_visitors or 0):,}</div></div>
                <div class="card"><div class="metric-title">Likely bots (heuristic)</div><div class="metric-val" style="color:#ef4444;">{(bot_blocks or 0):,}</div></div>
                <div class="card"><div class="metric-title">Avg. Load Time</div><div class="metric-val">{avg_load_str}</div></div>
            </div>
            <div class="card" style="margin-bottom: 1.5rem;">{svg_chart}</div>
            <div class="card">
                <h3 style="margin-top:0;">Recent Visitors Feed</h3>
                <table><tr><th>Visitor ID</th><th>OS / Browser</th><th>Path</th><th>Duration</th><th>Time</th><th>Status</th></tr>{recent_rows}</table>
            </div>
        </div>
        <div style="display: flex; flex-direction: column; gap: 1.5rem;">
            <div class="card" style="flex-grow: 1; text-align:center; display:flex; flex-direction:column; justify-content:center;">
                <h3 style="margin-top:0; color:#64748b;">Live visitors <span style="color:#10b981; float:right;">((•))</span></h3>
                <h2 style="font-size: 4rem; margin: 1rem 0;">{human_active_now}</h2><span style="color:#64748b; font-weight:bold;">LAST 5 MINUTES</span>
            </div>
        </div>
    </div>
</body></html>"""

# ==========================================
# 5. HTTP ROUTING & API
# ==========================================

TRACKER_JS = """
(function() {
    // Save currentScript synchronously; it is null in asynchronous callbacks.
    var script = document.currentScript;
    if (!script) return;
    var site = script.getAttribute('data-site');
    if (!site) return;
    var endpoint = new URL('/api/track', script.src).href;
    var interactions = 0;
    window.addEventListener('scroll', () => interactions++, {passive: true});
    window.addEventListener('click', () => interactions++, {passive: true});
    function send() {
        setTimeout(function() {
            var timing = performance.getEntriesByType('navigation')[0];
            var loadTime = timing && timing.domContentLoadedEventEnd > 0
                ? Math.round(timing.domContentLoadedEventEnd) : null;
            var params = new URLSearchParams(window.location.search);
            var body = JSON.stringify({
                path: window.location.pathname || '/',
                site_id: site,
                load_time: loadTime,
                interactions: interactions,
                utm_source: (params.get('utm_source') || 'Direct').slice(0,128)
            });
            // Simple CORS request. No application cookies or credentials are sent.
            fetch(endpoint, {method:'POST', body:body, headers:{'Content-Type':'text/plain'},
                credentials:'omit', keepalive:true}).catch(function() {});
        }, 1000);
    }
    if(document.readyState === 'complete') send();
    else window.addEventListener('load', send, {once:true});
})();
"""


def _strict_object(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError("Duplicate key")
        obj[key] = value
    return obj


def _reject_constant(_value):
    raise ValueError("Non-finite JSON number")


class BoundedHTTPServer(ThreadingHTTPServer):
    """Local server with a fixed concurrent connection budget and prompt rejection.

    This prevents one slow client from blocking the entire server and avoids
    unbounded thread creation; it is not an internet-facing reverse proxy.
    """
    request_queue_size = 16

    def __init__(self, server_address, handler, *, max_connections=8):
        if type(max_connections) is not int or not 1 <= max_connections <= 16:
            raise ValueError("max_connections must be 1–16")
        self._slots = BoundedSemaphore(max_connections)
        super().__init__(server_address, handler)

    def process_request(self, request, client_address):
        if self._slots.acquire(blocking=False):
            try:
                super().process_request(request, client_address)
            except BaseException:
                self._slots.release()
                raise
            return
        try:
            request.settimeout(0.25)
            request.sendall(
                b"HTTP/1.1 503 Service Unavailable\r\n"
                b"Connection: close\r\nContent-Length: 0\r\n"
                b"Retry-After: 1\r\nCache-Control: no-store\r\n\r\n"
            )
        except OSError:
            pass
        finally:
            self.shutdown_request(request)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._slots.release()


class ZeroTrackHandler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        # Bound a single slow request on the development server.
        self.connection.settimeout(10)

    def _public_origin(self):
        if PUBLIC_ORIGIN:
            return normalize_origin(PUBLIC_ORIGIN)
        return f"http://127.0.0.1:{self.server.server_port}"

    def _trusted_host(self):
        # A fixed public origin, never generate a tracker from an arbitrary Host.
        expected = urlparse(self._public_origin()).netloc
        return self.headers.get("Host", "").lower() == expected

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Frame-Options", "DENY")
        super().end_headers()

    def _send(self, body, status=200, kind="text/html; charset=utf-8", headers=()):
        data = body.encode("utf-8") if isinstance(body, str) else body
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(data)

    def _json(self, value, status=200, headers=()):
        self._send(json.dumps(value), status, "application/json; charset=utf-8", headers)

    def _redirect(self, destination):
        self._send(b"", 303, headers=(("Location", destination),))

    def _read_json(self, limit=16384, media=("application/json",)):
        if self.headers.get_content_type() not in media:
            self.send_error(415, "Unsupported content type")
            return None
        # Reject ambiguous framing (BaseHTTPRequestHandler does not decode chunks).
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1 or self.headers.get("Transfer-Encoding") is not None:
            self.send_error(400, "Expected one Content-Length")
            return None
        try:
            raw_length = lengths[0]
            if not raw_length.isascii() or not raw_length.isdecimal() or len(raw_length) > 10:
                raise ValueError("Invalid length")
            length = int(raw_length)
            if not 0 < length <= limit:
                self.send_error(413 if length > limit else 400, "Invalid payload length")
                return None
            raw = self.rfile.read(length)
            if len(raw) != length:
                raise ValueError("Incomplete body")
            payload = json.loads(raw.decode("utf-8"), object_pairs_hook=_strict_object,
                                 parse_constant=_reject_constant)
            if not isinstance(payload, dict):
                raise ValueError("Expected object")
            return payload
        except (ValueError, UnicodeError, RecursionError):
            self.send_error(400, "Invalid JSON object")
            return None
        except TimeoutError:
            self.send_error(408, "Body timed out")
            return None

    def _token_hash(self):
        try:
            cookie = SimpleCookie()
            cookie.load(self.headers.get("Cookie", ""))
            return session_digest(cookie[COOKIE_NAME].value) if COOKIE_NAME in cookie else None
        except CookieError:
            return None

    def _account(self):
        token_hash = self._token_hash()
        if not token_hash:
            return None
        with connect_db() as conn:
            row = conn.execute("SELECT account_id FROM sessions WHERE token_hash=? AND expires_at>?",
                               (token_hash, int(time.time()))).fetchone()
        return row[0] if row else None

    def _session_cookie(self, token, lifetime):
        secure = "; Secure" if self._public_origin().startswith("https://") else ""
        return f"{COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={lifetime}{secure}"

    def _session(self, conn, account):
        # New sessions are opaque random bearer tokens; only a digest is stored.
        token = secrets.token_urlsafe(32)
        now = int(time.time())
        conn.execute("DELETE FROM sessions WHERE expires_at<=?", (now,))
        old = self._token_hash()
        if old:
            conn.execute("DELETE FROM sessions WHERE token_hash=?", (old,))
        conn.execute("INSERT INTO sessions(token_hash, account_id, expires_at) VALUES (?,?,?)",
                     (session_digest(token), account, now + SESSION_LIFETIME))
        return self._session_cookie(token, SESSION_LIFETIME)

    def _sites(self, account):
        with connect_db() as conn:
            rows = conn.execute("SELECT id, domain, origin, mode FROM sites WHERE account_id=? AND mode IN ('live','demo') ORDER BY domain,id",
                                (account,)).fetchall()
        return [{"site_id": sid, "domain": domain, "origin": origin, "mode": mode} for sid, domain, origin, mode in rows]

    def _sites_page(self, account):
        cards = []
        for site in self._sites(account):
            path = "/dashboard?" + urlencode({"site": site["site_id"]})
            label = "Synthetic demo" if site["mode"] == "demo" else "Live collection"
            cards.append(f'<a href="{escape(path, quote=True)}" class="btn-dark" style="display:flex;justify-content:space-between;margin:.8rem 0;"><span>{escape(site["origin"])}</span><span>{label} →</span></a>')
        rows = "".join(cards) or '<p style="color:#94a3b8;">No sites yet. Add a live origin or a separate demo.</p>'
        return f"""<!doctype html><html lang="en"><head><meta charset="UTF-8"><title>My sites | ZeroTrack</title><style>{CSS_SHARED}</style></head><body>
          <nav class="nav"><a href="/" class="nav-logo"><span>@</span> ZeroTrack</a>
          <button class="btn-dark" onclick="fetch('/api/logout', {{method:'POST',headers:{{'Content-Type':'application/json'}},body:'{{}}'}}).then(r=>{{if(r.ok)window.location.href='/'}})">Sign out</button></nav>
          <main style="max-width:760px;margin:4rem auto;padding:0 1.5rem;"><h1>My sites</h1><p>Private dashboards, scoped to your account.</p>
          <a href="/onboarding" class="btn-blue">Add site</a>{rows}</main></body></html>"""

    def _run_request(self, method):
        try:
            method()
        except sqlite3.OperationalError as exc:
            code = getattr(exc, "sqlite_errorcode", 0)
            if (code & 0xff) not in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                raise
            self.send_error(503, "Analytics database temporarily busy")

    def do_GET(self):
        self._run_request(self._do_get)

    def _do_get(self):
        if not self._trusted_host():
            self.send_error(400, "Unexpected Host")
            return
        parsed = urlparse(self.path)
        qs = parse_qs(parsed.query)
        if parsed.path == "/":
            self._send(LANDING_HTML)
        elif parsed.path == "/auth":
            self._send(AUTH_HTML)
        elif parsed.path == "/track.js":
            self._send(TRACKER_JS, kind="application/javascript; charset=utf-8",
                       headers=(("Access-Control-Allow-Origin", "*"),))
        elif parsed.path in ("/onboarding", "/sites", "/api/sites", "/dashboard"):
            account = self._account()
            if not account:
                if parsed.path.startswith("/api/"):
                    self._json({"error": "Authentication required"}, 401)
                elif parsed.path == "/onboarding" or parsed.path == "/sites":
                    self._redirect("/auth")
                else:
                    self.send_error(401, "Authentication required")
                return
            if parsed.path == "/onboarding":
                self._send(ONBOARDING_HTML)
            elif parsed.path == "/sites":
                self._send(self._sites_page(account))
            elif parsed.path == "/api/sites":
                self._json({"sites": self._sites(account)})
            else:
                site_id = qs.get("site", [""])[0]
                try:
                    days = int(qs.get("days", ["30"])[0])
                except ValueError:
                    self.send_error(400, "Invalid day range")
                    return
                if days not in (7, 30) or not site_id:
                    self.send_error(400, "Expected site ID and 7 or 30 days")
                    return
                with connect_db() as conn:
                    exists = conn.execute("SELECT 1 FROM sites WHERE id=? AND account_id=? AND mode IN ('live','demo')",
                                          (site_id, account)).fetchone()
                if not exists:
                    self.send_error(404, "Site not found")
                    return
                self._send(get_dashboard_html(site_id, days))
        else:
            self.send_error(404)

    def do_POST(self):
        self._run_request(self._do_post)

    def _do_post(self):
        if not self._trusted_host():
            self.send_error(400, "Unexpected Host")
            return
        if self.path == "/api/track":
            self._track()
            return
        if self.path not in ("/api/signup", "/api/login", "/api/logout", "/api/register"):
            self.send_error(404)
            return
        # Cross-site forms cannot send application/json; browser cross-origin JSON
        # requests require preflight, which is not supported for management endpoints.
        origin = self.headers.get("Origin")
        if origin is not None and origin != self._public_origin():
            self.send_error(403, "Management origin not allowed")
            return
        payload = self._read_json()
        if payload is None:
            return
        if self.path in ("/api/signup", "/api/login"):
            self._auth(payload)
            return
        if self.path == "/api/logout":
            token = self._token_hash()
            with connect_db() as conn:
                if token:
                    conn.execute("DELETE FROM sessions WHERE token_hash=?", (token,))
            self._json({"success": True}, headers=(("Set-Cookie", self._session_cookie("", 0)),))
            return
        account = self._account()
        if not account:
            self._json({"error": "Authentication required"}, 401)
            return
        self._register(account, payload)

    def _auth(self, payload):
        try:
            email = normalize_email(payload.get("email"))
            password = payload.get("password")
            if self.path == "/api/signup":
                salt, digest = make_password(password)
                account = f"user_{uuid.uuid4().hex}"
                with connect_db() as conn:
                    conn.execute("INSERT INTO accounts(id,name) VALUES (?,?)", (account, "User"))
                    conn.execute("INSERT INTO credentials(account_id,email,salt,digest) VALUES (?,?,?,?)",
                                 (account, email, salt, digest))
                    cookie = self._session(conn, account)
            else:
                with connect_db() as conn:
                    row = conn.execute("SELECT account_id,salt,digest FROM credentials WHERE email=?", (email,)).fetchone()
                    # Perform the same bounded derivation on an unknown account.
                    valid = verify_password(password, row[1] if row else "0"*32, row[2] if row else "0"*64)
                    if not row or not valid:
                        self._json({"error": "Invalid credentials"}, 401)
                        return
                    cookie = self._session(conn, row[0])
            self._json({"success": True}, headers=(("Set-Cookie", cookie),))
        except ValueError:
            self._json({"error": "Invalid account credentials"}, 400)
        except sqlite3.IntegrityError:
            self._json({"error": "Unable to create account"}, 409)

    def _register(self, account, payload):
        try:
            origin = normalize_origin(payload.get("origin"))
            demo = payload.get("demo", False)
            if type(demo) is not bool:
                raise ValueError("Expected boolean demo")
        except ValueError:
            self.send_error(400, "Expected a valid origin and optional demo flag")
            return
        site_id = f"site_{uuid.uuid4().hex}"
        mode = "demo" if demo else "live"
        with connect_db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            total, demos = conn.execute("SELECT COUNT(*), COALESCE(SUM(mode='demo'),0) FROM sites WHERE account_id=?",
                                        (account,)).fetchone()
            if total >= 50 or (demo and demos >= 3):
                self._json({"error": "Account site limit reached"}, 409)
                return
            conn.execute("INSERT INTO sites(id,account_id,domain,mode,origin,pseudonym_key) VALUES (?,?,?,?,?,?)",
                         (site_id, account, urlparse(origin).netloc, mode, origin, secrets.token_hex(32)))
            if demo:
                auto_seed_traffic(site_id, conn)
        self._json({"success": True, "site_id": site_id, "origin": origin, "mode": mode,
                    "script_url": None if demo else self._public_origin() + "/track.js"})

    def _track(self):
        payload = self._read_json(8192, ("application/json", "text/plain"))
        if payload is None:
            return
        site = payload.get("site_id")
        path = payload.get("path", "/")
        utm = payload.get("utm_source", "Direct")
        load_time = payload.get("load_time")
        interactions = payload.get("interactions", 0)
        def valid_text(value, length):
            if not isinstance(value, str) or not 1 <= len(value) <= length:
                return False
            try:
                value.encode("utf-8")
            except UnicodeError:
                return False
            return all(ord(ch) >= 32 and ord(ch) != 127 for ch in value)
        if not (valid_text(site, 80) and valid_text(path, 2048) and valid_text(utm, 128)
                and path.startswith("/") and "?" not in path and "#" not in path):
            self.send_error(400, "Invalid telemetry strings")
            return
        if not (type(interactions) is int and 0 <= interactions <= 10**9
                and (load_time is None or (type(load_time) is int and 0 <= load_time <= 10**9))):
            self.send_error(400, "Invalid telemetry numbers")
            return
        origin = self.headers.get("Origin")
        ua = self.headers.get("User-Agent", "")
        now = int(time.time())
        with connect_db() as conn:
            row = conn.execute("SELECT origin,pseudonym_key FROM sites WHERE id=? AND mode='live'", (site,)).fetchone()
            if not row:
                self.send_error(404, "Live site not found")
                return
            if origin != row[0]:
                self.send_error(403, "Collection origin not allowed")
                return
            bot_prob = detector.predict_bot_probability(load_time, interactions)
            visitor = pseudonym(row[1], self.client_address[0], ua, now)
            device = "Mobile" if any(m in ua for m in ("Mobi", "Android", "iPhone")) else "Desktop"
            conn.execute("INSERT INTO pageviews(timestamp,site_id,path,device_type,os_type,utm_source,load_time,interactions,bot_prob,duration,session_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                         (now, site, path, device, "Other", utm, load_time, interactions, bot_prob, "", visitor))
        # Origin is exact match to a configured live site, not a wildcard.
        self._send(b"OK", kind="text/plain; charset=utf-8",
                   headers=(("Access-Control-Allow-Origin", origin), ("Vary", "Origin")))


if __name__ == "__main__":
    if PUBLIC_ORIGIN:
        normalize_origin(PUBLIC_ORIGIN)
    init_db()
    port = 8081
    print(f"ZeroTrack development server running on http://127.0.0.1:{port}")
    with BoundedHTTPServer(("127.0.0.1", port), ZeroTrackHandler) as server:
        server.serve_forever()
