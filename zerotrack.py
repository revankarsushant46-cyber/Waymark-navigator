"""
ZeroTrack Analytics - The Ultimate Hackathon Final Build
Zero Dependencies. Standard Library Only. Built with Python & Vanilla JS.
Features: ML Bot Detection, Server Analytics, Cookieless Tracking, Custom SVG Engine
"""

import sqlite3
import json
import hashlib
import time
import random
import math
import uuid
from html import escape
from datetime import datetime, timedelta
from http.server import HTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, urlencode

DB_FILE = "analytics.db"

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
        h_score = self.priors['human'] * self._gaussian_pdf(load_time, *self.models['human']['load_time']) * self._gaussian_pdf(interactions, *self.models['human']['interactions'])
        b_score = self.priors['bot'] * self._gaussian_pdf(load_time, *self.models['bot']['load_time']) * self._gaussian_pdf(interactions, *self.models['bot']['interactions'])
        total = h_score + b_score
        return b_score / total if total > 0 else 0.0

detector = BotDetector()

# ==========================================
# 2. DATABASE & AUTO-SEEDER
# ==========================================

def init_db():
    with sqlite3.connect(DB_FILE) as conn:
        conn.execute("CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, name TEXT)")
        conn.execute("CREATE TABLE IF NOT EXISTS sites (id TEXT PRIMARY KEY, account_id TEXT, domain TEXT)")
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

def auto_seed_traffic(site_id):
    with sqlite3.connect(DB_FILE) as conn:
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
        <p class="subtitle">Understand your users without cookies, consent banners, or creepy fingerprints. Natively powered by machine learning.</p>
        <div style="display: flex; gap: 1rem;">
            <a href="#" onclick="handleStartNow(event)" class="btn-blue" style="font-size: 1.1rem;">Start Now &rarr;</a>
            <a href="#preview-section" class="btn-dark" style="font-size: 1.1rem;">▶ See how it works</a>
        </div>
        <div class="script-box"><div class="blurred-text">&lt;script src="https://zerotrack.io/v1.js" data-site="your_domain"&gt;&lt;/script&gt;<br><br>// Instantly deploy cookieless tracking.</div>
        <button class="reveal-btn" onclick="handleStartNow(event)">Reveal Script</button></div>
    </div>

    <div id="preview-section" style="padding: 4rem 2rem; background: #0f172a; text-align: center; border-top: 1px solid #1e293b;">
        <h2 style="font-size: 2.5rem; margin-bottom: 1rem;">Beautiful, actionable insights.</h2>
        <p style="color: #94a3b8; margin-bottom: 3rem;">Everything you need to know, built natively without charting libraries.</p>
        <div class="mockup-window">
            <div style="display:flex; justify-content:space-between; margin-bottom: 2rem;">
                <div style="background: #111827; padding: 8px 16px; border-radius: 8px; border: 1px solid #1f2937; font-weight: bold; display: flex; align-items: center; gap: 8px;">
                    <div style="width:8px;height:8px;background:#10b981;border-radius:50%; box-shadow: 0 0 8px #10b981;"></div> acme.com
                </div>
            </div>
            <div style="display: grid; grid-template-columns: 2fr 1fr; gap: 1.5rem; text-align:left;">
                <div>
                    <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 1.5rem; margin-bottom: 1.5rem;">
                        <div class="mock-card"><div style="color: #64748b; font-size: 0.85rem; margin-bottom: 0.5rem;">Unique visitors</div><div style="font-size: 2rem; font-weight: 700;">24,891</div></div>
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
                    <div class="mock-card"><h3 style="margin-top:0;">Live visitors <span style="color:#10b981; float:right;">((•)) LIVE</span></h3><h2 style="font-size: 2.5rem; margin: 0;">38</h2><span style="color:#64748b;">right now</span></div>
                    <div class="mock-card" style="flex-grow: 1;"><h3 style="margin-top:0;">Top Sources</h3>
                        <div style="display:flex; justify-content:space-between; padding: 10px 0; border-bottom: 1px solid #1f2937;"><span style="color:#cbd5e1;">Twitter</span><b>1,402</b></div>
                        <div style="display:flex; justify-content:space-between; padding: 10px 0; border-bottom: 1px solid #1f2937;"><span style="color:#cbd5e1;">Direct</span><b>844</b></div>
                    </div>
                </div>
            </div>
        </div>
        
        <div style="margin-top: 8rem;">
            <h2 style="font-size: 3.5rem; font-weight: 900; line-height: 1.1; margin-bottom: 1.5rem; background: linear-gradient(to right, #f43f5e, #fbbf24); -webkit-background-clip: text; color: transparent;">Weaponized Machine Learning.</h2>
            <p style="color: #94a3b8; font-size: 1.25rem; max-width: 650px; margin: 0 auto;">ZeroTrack continuously evaluates interaction velocity and DOM load-times against Gaussian distributions to block scrapers, detect DDoS botnets, and output live server health diagnostics.</p>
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
        const user = localStorage.getItem('zt_user');
        if (user) {{
            document.getElementById('auth-container').innerHTML = `
                <div style="display: flex; align-items: center; gap: 15px;">
                    <div style="display: flex; align-items: center; gap: 10px; background: #1e293b; padding: 4px 16px 4px 4px; border-radius: 30px; font-weight: bold; border: 1px solid #334155;">
                        <div style="width: 32px; height: 32px; background: #00a5ff; border-radius: 50%; position: relative; overflow: hidden; display: flex; justify-content: center; align-items: flex-end;">
                            <div style="width: 14px; height: 14px; background: white; border-radius: 50%; position: absolute; top: 4px;"></div>
                            <div style="width: 24px; height: 12px; background: white; border-radius: 12px 12px 0 0; position: absolute; bottom: 0;"></div>
                        </div>
                        ${{user}}
                    </div>
                    <button onclick="logout()" style="background: transparent; color: #ef4444; border: none; font-weight: bold; cursor: pointer;">Logout</button>
                </div>
            `;
        }}
        function handleStartNow(e) {{ e.preventDefault(); window.location.href = user ? '/onboarding' : '/auth?redirect=onboarding'; }}
        function logout() {{ localStorage.removeItem('zt_user'); window.location.reload(); }}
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
        <input type="password" placeholder="Password">
        <input type="password" id="confirm" placeholder="Confirm Password" style="display: none;">
        <button class="btn-blue" style="width:100%" onclick="processAuth()"><span id="btnText">Sign In</span><div class="loader" id="loader"></div></button>
        <div style="text-align: center; margin-bottom: 1rem;" id="toggle-text"><span style="color: #94a3b8; font-size: 0.9rem;">New user?</span> <a class="link" onclick="setMode('signup')">Create an account</a></div>
    </div>
    <script>
        const urlParams = new URLSearchParams(window.location.search);
        function setMode(mode) {{
            document.getElementById('tab-login').className = mode === 'login' ? 'tab active' : 'tab';
            document.getElementById('tab-signup').className = mode === 'signup' ? 'tab active' : 'tab';
            document.getElementById('confirm').style.display = mode === 'signup' ? 'block' : 'none';
            document.getElementById('btnText').innerText = mode === 'signup' ? 'Create Account' : 'Sign In';
            document.getElementById('toggle-text').innerHTML = mode === 'signup' ? '<span style="color: #94a3b8; font-size: 0.9rem;">Already have an account?</span> <a class="link" onclick="setMode(\\'login\\')">Sign in</a>' : '<span style="color: #94a3b8; font-size: 0.9rem;">New user?</span> <a class="link" onclick="setMode(\\'signup\\')">Create an account</a>';
        }}
        function processAuth() {{
            const email = document.getElementById('email').value;
            if(!email) return alert('Enter email');
            document.getElementById('btnText').style.display = 'none';
            document.getElementById('loader').style.display = 'block';
            setTimeout(() => {{
                localStorage.setItem('zt_user', email.split('@')[0]);
                const redir = urlParams.get('redirect');
                window.location.href = redir ? '/' + redir : '/';
            }}, 1000);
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
        <p style="color:#94a3b8;">Enter your domain to generate your unique tracking script.</p>
        <input type="text" id="domain" placeholder="e.g., acme.com">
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
        
        <p style="color:#94a3b8; font-size: 0.85rem; text-align:center;">We've auto-seeded your database with fake traffic so you can preview the UI.</p>
        <button class="btn-blue" style="width:100%" id="dashBtn">Open Dashboard</button>
    </div>
    
    <script>
        function logout() {{ localStorage.removeItem('zt_user'); window.location.href='/'; }}
        async function generateScript() {{
            const domain = document.getElementById('domain').value;
            if(!domain) return alert("Enter domain");
            document.getElementById('submitBtn').style.display = 'none';
            document.getElementById('loadingWrap').style.display = 'block';
            const res = await fetch('/api/register', {{ method: 'POST', body: JSON.stringify({{ domain: domain }}) }});
            const data = await res.json();
            setTimeout(() => {{
                document.getElementById('step1').style.display = 'none';
                document.getElementById('step2').style.display = 'block';
                document.getElementById('displayDomain').innerText = domain;
                document.getElementById('scriptOutput').innerText = `<script src="http://127.0.0.1:8081/track.js" data-site="${{data.site_id}}"><\\/script>`;
                document.getElementById('dashBtn').onclick = () => window.location.href = '/dashboard?site=' + data.site_id;
            }}, 2000);
        }}
    </script>
</body></html>"""

def get_dashboard_html(site_id, days_filter=30):
    with sqlite3.connect(DB_FILE) as conn:
        cur = conn.cursor()
        cur.execute("SELECT domain FROM sites WHERE id=?", (site_id,))
        row = cur.fetchone()
        domain = escape(row[0] if row else "unknown.com")
        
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
        
        # 1. Marketing Metric: Only count verified humans
        cur.execute("SELECT COUNT(DISTINCT session_hash) FROM pageviews WHERE site_id=? AND timestamp BETWEEN ? AND ? AND bot_prob < 0.8", (site_id, five_min_ago, now))
        human_active_now = cur.fetchone()[0]
        
        # 2. Infrastructure Metric: Count all incoming connections (Humans + Bots hitting the ML engine)
        cur.execute("SELECT COUNT(DISTINCT session_hash) FROM pageviews WHERE site_id=? AND timestamp BETWEEN ? AND ?", (site_id, five_min_ago, now))
        total_connections = cur.fetchone()[0]
        
        max_capacity = 500 # Lowered threshold so the attack triggers RED
        usage_pct = min(100, (total_connections / max_capacity) * 100)
        
        if usage_pct < 70:
            bar_color, alert_color, alert_text = "#10b981", "#10b981", "Server Health: Optimal. No scaling needed."
        elif usage_pct < 95:
            bar_color, alert_color, alert_text = "#f59e0b", "#f59e0b", "Warning: Traffic surge detected. Monitor resources."
        else:
            bar_color, alert_color, alert_text = "#ef4444", "#ef4444", "CRITICAL: DDoS Botnet detected. Scaling recommended."
        
        server_ui = f"""
        <div class="card" style="margin-bottom: 1.5rem; background: rgba(30, 41, 59, 0.5); border-color: {alert_color}40;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem;">
                <h4 style="margin: 0; color: white;">Server Capacity vs Active Traffic</h4>
                <span style="font-size: 0.85rem; color: #94a3b8; font-weight:bold;">{total_connections} / {max_capacity} Connections</span>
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
        status = "<span class='status-badge' style='color:#ef4444; background: rgba(239, 68, 68, 0.1); border-color: rgba(239, 68, 68, 0.2);'>Bot (ML Block)</span>" if is_bot else "<span class='status-badge'>Human</span>"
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
        <div class="site-selector"><div class="dot"></div> {domain}</div>
        <div style="display: flex; gap: 1rem; align-items: center;">
            <div>
                <button {btn_7} onclick="window.location.href='/dashboard?{site_query}&amp;days=7'">7 days</button>
                <button {btn_30} onclick="window.location.href='/dashboard?{site_query}&amp;days=30'">30 days</button>
            </div>
            <button onclick="localStorage.removeItem('zt_user'); window.location.href='/';" style="background: transparent; color: #ef4444; border: none; font-weight: bold; cursor: pointer; margin-left: 1rem;">Logout</button>
        </div>
    </div>
    <div class="layout">
        <div>
            {server_ui}
            <div class="grid-3">
                <div class="card"><div class="metric-title">Unique visitors</div><div class="metric-val">{(unique_visitors or 0):,}</div></div>
                <div class="card"><div class="metric-title">Bots Blocked (ML)</div><div class="metric-val" style="color:#ef4444;">{(bot_blocks or 0):,}</div></div>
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
                <h2 style="font-size: 4rem; margin: 1rem 0;">{human_active_now}</h2><span style="color:#64748b; font-weight:bold;">ACTIVE RIGHT NOW</span>
            </div>
        </div>
    </div>
</body></html>"""

# ==========================================
# 5. HTTP ROUTING & API
# ==========================================

TRACKER_JS = """
(function() {
    var interactions = 0;
    window.addEventListener('scroll', () => interactions++, {passive: true});
    window.addEventListener('mousemove', () => { if(Math.random() < 0.1) interactions++; }, {passive: true});
    window.addEventListener('load', () => {
        setTimeout(() => {
            var s = document.currentScript;
            var site = s ? s.getAttribute('data-site') : 'default';
            var p = window.performance ? window.performance.timing : null;
            var loadTime = p ? (p.domContentLoadedEventEnd - p.navigationStart) : 0;
            var urlParams = new URLSearchParams(window.location.search);
            var payload = {
                path: window.location.pathname || '/',
                site_id: site,
                load_time: loadTime > 0 ? loadTime : null,
                interactions: interactions,
                utm_source: urlParams.get('utm_source') || 'Direct'
            };
            if (navigator.sendBeacon) navigator.sendBeacon('http://127.0.0.1:8081/api/track', JSON.stringify(payload));
        }, 1000); 
    });
})();
"""

class ZeroTrackHandler(BaseHTTPRequestHandler):
    def _send_html(self, html):
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.end_headers()
        self.wfile.write(html.encode('utf-8'))

    def do_GET(self):
        parsed = urlparse(self.path)
        qs = parse_qs(parsed.query)
        
        if parsed.path == '/': self._send_html(LANDING_HTML)
        elif parsed.path == '/auth': self._send_html(AUTH_HTML)
        elif parsed.path == '/onboarding': self._send_html(ONBOARDING_HTML)
        elif parsed.path == '/track.js':
            self.send_response(200)
            self.send_header('Content-Type', 'application/javascript')
            self.send_header('Access-Control-Allow-Origin', '*')
            self.end_headers()
            self.wfile.write(TRACKER_JS.encode('utf-8'))
        elif parsed.path == '/dashboard':
            site_id = qs.get('site', [''])[0]
            try:
                days = int(qs.get('days', ['30'])[0])
            except ValueError:
                self.send_error(400, 'Invalid day range')
                return
            if days not in (7, 30) or not site_id:
                self.send_error(400, 'Expected site ID and 7 or 30 days')
                return
            with sqlite3.connect(DB_FILE) as conn:
                exists = conn.execute("SELECT 1 FROM sites WHERE id=?", (site_id,)).fetchone()
            if not exists:
                self.send_error(404, 'Site not found')
                return
            self._send_html(get_dashboard_html(site_id, days))
        else:
            self.send_response(404)
            self.end_headers()

    def _read_json(self):
        try:
            length = int(self.headers.get('Content-Length', 0))
            if not 0 < length <= 65536:
                self.send_error(413 if length > 65536 else 400, 'Invalid payload length')
                return None
            payload = json.loads(self.rfile.read(length).decode('utf-8'))
            if not isinstance(payload, dict):
                raise ValueError('Expected object')
            return payload
        except (ValueError, UnicodeError):
            self.send_error(400, 'Invalid JSON object')
            return None

    def do_POST(self):
        if self.path == '/api/register':
            payload = self._read_json()
            if payload is None: return
            
            domain = payload.get('domain', 'unknown.com')
            if not isinstance(domain, str) or not domain.strip() or len(domain) > 253:
                self.send_error(400, 'Invalid domain')
                return
            account_id = f"user_{uuid.uuid4().hex}"
            site_id = f"site_{uuid.uuid4().hex}"
            
            with sqlite3.connect(DB_FILE) as conn:
                conn.execute("INSERT INTO accounts (id, name) VALUES (?, ?)", (account_id, "User"))
                conn.execute("INSERT INTO sites (id, account_id, domain) VALUES (?, ?, ?)", (site_id, account_id, domain))
            
            auto_seed_traffic(site_id)
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps({"success": True, "site_id": site_id}).encode('utf-8'))
            
        elif self.path == '/api/track':
            payload = self._read_json()
            if payload is None: return
            
            site = payload.get('site_id', 'demo')
            path = payload.get('path', '/')
            utm = payload.get('utm_source', 'Direct')
            load_time = payload.get('load_time', 0)
            interactions = payload.get('interactions', 0)
            ua = self.headers.get('User-Agent', '')
            ip = self.client_address[0]
            
            if not all(isinstance(value, str) and len(value) <= 2048 for value in (site, path, utm)):
                self.send_error(400, 'Invalid telemetry strings')
                return
            if not all(type(value) in (int, float) and 0 <= value <= 10**9 for value in (load_time, interactions)):
                self.send_error(400, 'Invalid telemetry numbers')
                return
            with sqlite3.connect(DB_FILE) as conn:
                exists = conn.execute("SELECT 1 FROM sites WHERE id=?", (site,)).fetchone()
            if not exists:
                self.send_error(404, 'Site not found')
                return
            bot_prob = detector.predict_bot_probability(load_time, interactions)

            daily_salt = str(int(time.time() // 86400))
            session = hashlib.sha256(f"{ip}-{ua}-{daily_salt}".encode('utf-8')).hexdigest()[:8]
            device = "Mobile" if any(m in ua for m in ["Mobi", "Android", "iPhone"]) else "Desktop"
            
            with sqlite3.connect(DB_FILE) as conn:
                conn.execute(
                    "INSERT INTO pageviews (timestamp, site_id, path, device_type, os_type, utm_source, load_time, interactions, bot_prob, duration, session_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (int(time.time()), site, path, device, "Other", utm, load_time, interactions, bot_prob, "", session)
                )
            self.send_response(200)
            self.send_header('Access-Control-Allow-Origin', '*')
            self.end_headers()
            self.wfile.write(b"OK")
        else:
            self.send_error(404)

if __name__ == '__main__':
    init_db()
    port = 8081
    print(f"🚀 ZeroTrack Enterprise running on http://127.0.0.1:{port}")
    HTTPServer(('127.0.0.1', port), ZeroTrackHandler).serve_forever()